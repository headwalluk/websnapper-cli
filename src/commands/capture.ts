import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { Command, CommandContext, CommandResult } from '../command.js';
import { ExitCode } from '../exit-codes.js';
import { failureResult, selectHosts, tryHosts } from '../failover.js';
import type { StoredHost } from '../hosts.js';
import { classifyNetworkError, type Outcome } from '../http/classify.js';
import { toNetworkError, type NetworkError } from '../http/request.js';
import { openSnapshot, snapshotMetadata, type SnapshotMetadata } from '../http/websnapper.js';
import { formatBytes } from '../output.js';
import { ClientError, localError, usageError } from '../results.js';
import { parseTarget } from '../target.js';

const STDOUT_PATH = '-';
const EMPTY_IMAGE_DETAIL = '200 with an empty image';
const PART_NAME_RANDOM_BYTES = 6;
const PART_SUFFIX = '.part';
const GENERATED_PREFIX = 'wsnap';
const LAST_NAME_SUFFIX = 1000;
/** Keeps a generated name within the usual 255-byte limit; a host name alone can reach 253. */
const GENERATED_HOST_MAX_LENGTH = 200;
const PERMISSION_BITS = 0o777;
const DEFAULT_FILE_MODE = 0o666;
const INTEGER_PATTERN = /^\d+$/;
const UNSAFE_NAME_CHARACTERS = /[^a-z0-9.-]+/gi;
const FORMATS = ['png', 'jpeg', 'webp'] as const;
const WAIT_MODES = ['load', 'networkidle'] as const;
const COLOR_SCHEMES = ['light', 'dark'] as const;
const FILE_EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const FALLBACK_EXTENSION = 'img';
/** Errors from link() on filesystems without hard links; the name is then claimed with an exclusive copy. */
const HARD_LINK_UNSUPPORTED_CODES = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'];

/** Whole-number options and their /v1/snapshot parameters. */
const INTEGER_OPTIONS = [
  { option: 'width', parameter: 'width', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  { option: 'height', parameter: 'height', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  { option: 'quality', parameter: 'quality', minimum: 1, maximum: 100 },
  { option: 'delay', parameter: 'delay_ms', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
] as const;

/** Fixed-choice options and their /v1/snapshot parameters. */
const CHOICE_OPTIONS = [
  { option: 'format', parameter: 'format', allowed: FORMATS },
  { option: 'wait', parameter: 'wait', allowed: WAIT_MODES },
  { option: 'color-scheme', parameter: 'color_scheme', allowed: COLOR_SCHEMES },
] as const;

/** A capture request checked as far as the client can: the target, the query and where the image goes. */
interface CapturePlan {
  target: URL;
  query: URLSearchParams;
  /** The --output value; undefined for a generated name. */
  output: string | undefined;
}

/** Where an attempt writes the image. */
interface Sink {
  toStdout: boolean;
  /** Discards anything an earlier attempt wrote. */
  begin(): Promise<void>;
  write(chunk: Buffer): Promise<void>;
}

interface CaptureAttempt {
  outcome: Outcome;
  bytes: number;
  metadata?: SnapshotMetadata;
  writeError?: Error;
  /** Set when trying another host would be wrong: a write failed, or image bytes already reached stdout. */
  stop?: boolean;
}

/** Builds the /v1/snapshot query from the options, collecting every problem the client can see. */
function buildQuery(context: CommandContext, target: URL | undefined, problems: string[]): URLSearchParams {
  const { strings, flags } = context.args;
  const query = new URLSearchParams(target === undefined ? {} : { url: target.href });

  if (strings.viewport !== undefined) {
    if (strings.viewport.trim() === '') {
      problems.push('--viewport needs a preset name. "wsnap viewports" lists them.');
    }
    query.set('viewport', strings.viewport);
  }
  for (const { option, parameter, minimum, maximum } of INTEGER_OPTIONS) {
    const value = strings[option];
    if (value === undefined) {
      continue;
    }
    if (!INTEGER_PATTERN.test(value) || Number(value) < minimum || Number(value) > maximum) {
      const range = maximum === Number.MAX_SAFE_INTEGER ? `${minimum} or more` : `${minimum} to ${maximum}`;
      problems.push(`--${option} must be a whole number, ${range}; got "${value}".`);
    }
    query.set(parameter, String(Number(value)));
  }
  if (flags.has('full')) {
    query.set('full', '1');
  }
  for (const { option, parameter, allowed } of CHOICE_OPTIONS) {
    const value = strings[option];
    if (value !== undefined && !(allowed as readonly string[]).includes(value)) {
      problems.push(`--${option} must be ${allowed.join(', ')}; got "${value}".`);
    }
    if (value !== undefined) {
      query.set(parameter, value);
    }
  }

  // The server refuses these combinations with a 400, which counts as a ban strike.
  const { viewport, width, height, format, quality } = strings;
  if (viewport !== undefined && (width !== undefined || height !== undefined)) {
    problems.push('Use --viewport, or --width with --height or --full; not both.');
  } else if (height !== undefined && width === undefined) {
    problems.push('--height needs --width.');
  } else if (width !== undefined && height === undefined && !flags.has('full')) {
    problems.push('--width needs --height or --full.');
  }
  if (format === 'png' && quality !== undefined) {
    problems.push('--quality applies to jpeg and webp only.');
  }
  return query;
}

/** Problems with --output: empty, or stdout when stdout can't take an image. */
function outputProblems(context: CommandContext): string[] {
  const output = context.args.strings.output;
  const problems: string[] = [];
  if (output === '') {
    problems.push('--output needs a path, or - for stdout.');
  } else if (output === STDOUT_PATH && context.args.flags.has('json')) {
    problems.push('--json and --output - both write to stdout. Use one.');
  } else if (output === STDOUT_PATH && context.stdout.isTTY === true) {
    problems.push('Not writing an image to a terminal. Redirect stdout, or use --output <file>.');
  }
  return problems;
}

/** Checks the arguments and builds the plan, or lists every problem. */
function planCapture(context: CommandContext): CapturePlan | { problems: string[] } {
  const parsed = parseTarget(context.operands, captureCommand.usage);
  const problems = 'problem' in parsed ? [parsed.problem] : [];
  const query = buildQuery(context, 'target' in parsed ? parsed.target : undefined, problems);
  problems.push(...outputProblems(context));
  return problems.length > 0 || !('target' in parsed)
    ? { problems }
    : { target: parsed.target, query, output: context.args.strings.output };
}

/** wsnap-<target host>-<YYYYMMDD-HHMMSS>, in local time, without an extension. */
export function generatedBaseName(target: URL, now: Date): string {
  const host = target.hostname.replace(UNSAFE_NAME_CHARACTERS, '-').replace(/^-+|-+$/g, '').slice(0, GENERATED_HOST_MAX_LENGTH);
  const twoDigits = (value: number): string => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}${twoDigits(now.getMonth() + 1)}${twoDigits(now.getDate())}`;
  const time = `${twoDigits(now.getHours())}${twoDigits(now.getMinutes())}${twoDigits(now.getSeconds())}`;
  return `${GENERATED_PREFIX}-${host}-${date}-${time}`;
}

/** A sink writing to the .part file from its start. */
function fileSink(handle: FileHandle): Sink {
  let position = 0;
  return {
    toStdout: false,
    begin: async () => {
      position = 0;
      await handle.truncate(0);
    },
    write: async (chunk) => {
      // A write may take only part of the buffer (a nearly full disk); carry on until it is all written.
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, position);
        if (bytesWritten === 0) {
          throw new Error('The disk accepted no more data.');
        }
        offset += bytesWritten;
        position += bytesWritten;
      }
    },
  };
}

/** A sink writing to a stream, waiting for each chunk to be taken. */
function streamSink(stream: Writable): Sink {
  return {
    toStdout: true,
    begin: () => Promise.resolve(),
    write: (chunk) => new Promise((resolve, reject) => {
      stream.write(chunk, (error) => (error ? reject(error) : resolve()));
    }),
  };
}

/** Copies a response body into a sink, keeping a failure on either side apart from the other. */
async function copyBody(body: Readable, sink: Sink): Promise<{ bytes: number; networkError?: NetworkError; writeError?: Error }> {
  let bytes = 0;
  let writeError: Error | undefined;
  let networkError: NetworkError | undefined;
  try {
    for await (const chunk of body) {
      const buffer = chunk as Buffer;
      try {
        await sink.write(buffer);
      } catch (error) {
        writeError = error as Error;
        // Leaving the loop destroys the body, so the download stops too.
        break;
      }
      bytes += buffer.length;
    }
  } catch (error) {
    networkError = toNetworkError(error);
  }
  return { bytes, ...(networkError === undefined ? {} : { networkError }), ...(writeError === undefined ? {} : { writeError }) };
}

/** Asks one host for the screenshot and streams it into the sink. */
async function captureFrom(host: StoredHost, query: URLSearchParams, sink: Sink, context: CommandContext): Promise<CaptureAttempt> {
  await sink.begin();
  const opened = await openSnapshot(host, query, context.client);
  let attempt: CaptureAttempt = { outcome: opened.outcome, bytes: 0 };
  if (opened.response !== undefined) {
    const copied = await copyBody(opened.response.body, sink);
    if (copied.writeError !== undefined) {
      attempt = { outcome: opened.outcome, bytes: copied.bytes, writeError: copied.writeError, stop: true };
    } else if (copied.networkError !== undefined) {
      attempt = { outcome: classifyNetworkError(copied.networkError, true), bytes: copied.bytes, stop: sink.toStdout && copied.bytes > 0 };
    } else if (copied.bytes === 0) {
      attempt = { outcome: { kind: 'unhealthy', detail: EMPTY_IMAGE_DETAIL }, bytes: 0 };
    } else {
      attempt = { outcome: opened.outcome, bytes: copied.bytes, metadata: snapshotMetadata(opened.response.headers) };
    }
  }
  return attempt;
}

/** Exit 1, write_error. */
function writeFailure(error: unknown): CommandResult {
  return localError(ClientError.writeError, [`Cannot save the screenshot: ${(error as Error).message}`]);
}

/** The permission bits of the file an --output path would replace; undefined when there is none. */
async function replacedFileMode(output: string): Promise<number | undefined> {
  let mode: number | undefined;
  try {
    const stats = await stat(output);
    if (stats.isDirectory()) {
      throw new Error(`${output} is a directory.`);
    }
    mode = stats.mode & PERMISSION_BITS;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  return mode;
}

interface PartFile {
  handle: FileHandle;
  partPath: string;
}

/** Closes and deletes a .part file. */
async function discardPart({ handle, partPath }: PartFile): Promise<void> {
  await handle.close();
  await rm(partPath, { force: true });
}

/** Creates this run's own .part file before any request, with the permissions of the file it will replace. */
async function openPart(output: string | undefined): Promise<PartFile | { result: CommandResult }> {
  const directory = output?.endsWith('/') === true ? output : dirname(output ?? '');
  const partPath = join(directory, `${GENERATED_PREFIX}-${randomBytes(PART_NAME_RANDOM_BYTES).toString('hex')}${PART_SUFFIX}`);
  let part: PartFile | undefined;
  let opened: PartFile | { result: CommandResult };
  try {
    const mode = output === undefined ? undefined : await replacedFileMode(output);
    // 'wx' (O_CREAT | O_EXCL): never truncates an existing file or follows a symlink planted at the name.
    part = { handle: await open(partPath, 'wx', mode ?? DEFAULT_FILE_MODE), partPath };
    // The umask may have removed bits the replaced file had.
    if (mode !== undefined && ((await part.handle.stat()).mode & PERMISSION_BITS) !== mode) {
      await part.handle.chmod(mode);
    }
    opened = part;
  } catch (error) {
    if (part !== undefined) {
      await discardPart(part);
    }
    opened = { result: writeFailure(error) };
  }
  return opened;
}

/** Gives the finished .part file a name with an exclusive copy; false when the name is taken. */
async function copyWithoutOverwrite(partPath: string, candidate: string): Promise<boolean> {
  let copied = true;
  try {
    await copyFile(partPath, candidate, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    copied = false;
  }
  return copied;
}

/** Gives the finished .part file a second name, never replacing a file; false when the name is taken. */
async function linkWithoutOverwrite(partPath: string, candidate: string): Promise<boolean> {
  let linked = true;
  try {
    await link(partPath, candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') {
      linked = false;
    } else if (HARD_LINK_UNSUPPORTED_CODES.includes(code)) {
      linked = await copyWithoutOverwrite(partPath, candidate);
    } else {
      throw error;
    }
  }
  return linked;
}

/** Names the finished file <base>.<ext>, or <base>-2.<ext>, -3 and so on when taken. The .part is left for the caller. */
async function placeAtFreeName(partPath: string, base: string, extension: string): Promise<string> {
  let placed: string | undefined;
  for (let suffix = 1; suffix <= LAST_NAME_SUFFIX; suffix += 1) {
    const candidate = suffix === 1 ? `${base}.${extension}` : `${base}-${suffix}.${extension}`;
    if (await linkWithoutOverwrite(partPath, candidate)) {
      placed = candidate;
      break;
    }
  }
  if (placed === undefined) {
    throw new Error(`${base}.${extension} and ${LAST_NAME_SUFFIX - 1} numbered names after it are all taken.`);
  }
  return placed;
}

/** Exit 0: the --json fields and the human line. */
function successResult(host: StoredHost, path: string, bytes: number, metadata: SnapshotMetadata, toStdout: boolean): CommandResult {
  return {
    exitCode: ExitCode.success,
    data: { host: host.url, path, bytes, ...metadata },
    text: toStdout ? '' : `Screenshot saved as ${path} ${formatBytes(bytes)}`,
  };
}

/** Captures into a .part file, trying hosts in order, then gives it its final name. The .part never survives. */
async function captureToFile(context: CommandContext, plan: CapturePlan, hosts: StoredHost[]): Promise<CommandResult> {
  const base = generatedBaseName(plan.target, context.now());
  const opened = await openPart(plan.output);
  if ('result' in opened) {
    return opened.result;
  }

  const { handle, partPath } = opened;
  let result: CommandResult;
  try {
    const sink = fileSink(handle);
    const { last, attempts } = await tryHosts(hosts, context, (host) => captureFrom(host, plan.query, sink, context));
    if (last.writeError !== undefined) {
      result = writeFailure(last.writeError);
    } else if (last.outcome.kind === 'success' && last.metadata !== undefined) {
      const extension = FILE_EXTENSIONS[last.metadata.contentType] ?? FALLBACK_EXTENSION;
      try {
        const path = plan.output ?? await placeAtFreeName(partPath, base, extension);
        if (plan.output !== undefined) {
          await rename(partPath, plan.output);
        }
        result = successResult(last.host, path, last.bytes, last.metadata, false);
      } catch (error) {
        result = writeFailure(error);
      }
    } else {
      result = failureResult(last, attempts);
    }
  } finally {
    await discardPart(opened);
  }
  return result;
}

/** Captures straight to stdout. Once bytes are out, a cut-off body is not retried elsewhere. */
async function captureToStdout(context: CommandContext, plan: CapturePlan, hosts: StoredHost[]): Promise<CommandResult> {
  const sink = streamSink(context.stdout);
  const { last, attempts } = await tryHosts(hosts, context, (host) => captureFrom(host, plan.query, sink, context));
  let result: CommandResult;
  if (last.writeError !== undefined) {
    result = writeFailure(last.writeError);
  } else if (last.outcome.kind === 'success' && last.metadata !== undefined) {
    result = successResult(last.host, STDOUT_PATH, last.bytes, last.metadata, true);
  } else {
    result = failureResult(last, attempts);
  }
  return result;
}

/** Takes a screenshot of a URL with the first working host. */
async function runCapture(context: CommandContext): Promise<CommandResult> {
  const plan = planCapture(context);
  if ('problems' in plan) {
    return usageError(plan.problems);
  }
  const selection = await selectHosts(context);
  if ('result' in selection) {
    return selection.result;
  }
  return plan.output === STDOUT_PATH ? captureToStdout(context, plan, selection.hosts) : captureToFile(context, plan, selection.hosts);
}

export const captureCommand: Command = {
  path: ['capture'],
  summary: 'Take a screenshot of a URL.',
  usage: 'wsnap capture <url> [-o <file> | -o -] [--viewport <slug> | --width <px> (--height <px> | --full)] [--full]'
    + ' [--format png|jpeg|webp] [--quality 1-100] [--wait load|networkidle] [--delay <ms>] [--color-scheme light|dark] [--host <host>]',
  options: ['host', 'output', 'viewport', 'width', 'height', 'full', 'format', 'quality', 'wait', 'delay', 'color-scheme'],
  run: runCapture,
};
