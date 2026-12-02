import type { CommandContext, CommandResult } from './command.js';
import { loadStore } from './config/store.js';
import { ExitCode } from './exit-codes.js';
import { displayHost, findHost, type StoredHost } from './hosts.js';
import { describeOutcome, isFailover, outcomeFields, type Outcome } from './http/classify.js';
import { columns, escapeControlCharacters } from './output.js';
import { CLI_NAME, ClientError, localError } from './results.js';

/** One host tried, and how it went. */
export interface Attempt {
  host: StoredHost;
  outcome: Outcome;
}

/** The hosts a command should use: all of them in order, or the one --host names. */
export type HostSelection = { hosts: StoredHost[] } | { result: CommandResult };

const NO_HOST_MESSAGE = 'No working websnapper host.';

/** Loads the store and picks the hosts to use; no hosts or an unknown --host is a result to report. */
export async function selectHosts(context: CommandContext): Promise<HostSelection> {
  const { hosts } = await loadStore(context.settings.configPath, context.currentUid);
  const wanted = context.args.strings.host;
  const found = wanted === undefined ? undefined : findHost(hosts, wanted);
  let selection: HostSelection;

  if (hosts.length === 0) {
    selection = { result: localError(ClientError.notConfigured, [`Not yet configured. Add a host with: ${CLI_NAME} host add <host>`]) };
  } else if (found === undefined) {
    selection = { hosts };
  } else if ('problem' in found) {
    selection = { result: localError(ClientError.unknownHost, [found.problem]) };
  } else {
    selection = { hosts: [found.host] };
  }
  return selection;
}

/** Tries hosts in order until one gives an outcome that isn't a host failure, or attempt says stop. */
export async function tryHosts<Result extends { outcome: Outcome; stop?: boolean }>(
  hosts: readonly StoredHost[],
  context: CommandContext,
  attemptHost: (host: StoredHost) => Promise<Result>,
): Promise<{ last: Result & { host: StoredHost }; attempts: Attempt[] }> {
  const attempts: Attempt[] = [];
  let last: (Result & { host: StoredHost }) | undefined;
  for (const host of hosts) {
    last = { ...await attemptHost(host), host };
    attempts.push({ host, outcome: last.outcome });
    if (last.stop === true || !isFailover(last.outcome) || context.signal.aborted) {
      break;
    }
    context.logger.info(escapeControlCharacters(`${displayHost(host.url)}: ${describeOutcome(last.outcome)}; trying the next host`));
  }
  if (last === undefined) {
    throw new Error('tryHosts needs at least one host.');
  }
  return { last, attempts };
}

/** An attempt as it appears in --json: the host URL, the outcome kind and its fields. */
export function attemptData(attempt: Attempt): Record<string, unknown> {
  return { host: attempt.host.url, outcome: attempt.outcome.kind, ...outcomeFields(attempt.outcome) };
}

/** Exit 4: every host failed. Lists each attempt; says when every host only asked to wait, with the soonest retry. */
export function noHostResult(attempts: readonly Attempt[]): CommandResult {
  const waits = attempts.map((attempt) => attempt.outcome).filter((outcome) => outcome.kind === 'busy' || outcome.kind === 'rate_limited');
  const retryAfters = waits.flatMap((outcome) => ('retryAfter' in outcome && outcome.retryAfter !== undefined ? [outcome.retryAfter] : []));
  const soonest = retryAfters.length === 0 ? undefined : Math.min(...retryAfters);
  const lines = [
    'No working websnapper host:',
    ...columns(attempts.map((attempt) => [displayHost(attempt.host.url), describeOutcome(attempt.outcome)])).map((line) => `  ${line}`),
  ];
  if (waits.length === attempts.length) {
    lines.push(`Every host is busy or rate limited.${soonest === undefined ? '' : ` Try again in ${soonest} s.`}`);
  }
  return {
    exitCode: ExitCode.noHost,
    data: {
      error: ClientError.noHost,
      message: NO_HOST_MESSAGE,
      attempts: attempts.map(attemptData),
      ...(soonest === undefined || waits.length !== attempts.length ? {} : { retryAfter: soonest }),
    },
    text: lines.join('\n'),
  };
}

/** The result for a last attempt that didn't succeed: target failed (2), refused (3), or no working host (4). */
export function failureResult(last: Attempt, attempts: readonly Attempt[]): CommandResult {
  const { outcome } = last;
  const via = displayHost(last.host.url);
  let result: CommandResult;
  if (outcome.kind === 'target_failed' || outcome.kind === 'refused') {
    const message = outcome.message ?? outcome.error;
    const failed = outcome.kind === 'target_failed';
    result = {
      exitCode: failed ? ExitCode.targetFailed : ExitCode.refused,
      data: { error: outcome.error, message, host: last.host.url, ...outcomeFields(outcome) },
      text: `${failed ? 'Target failed' : 'Refused'}: ${message} (via ${via})`,
    };
  } else {
    result = noHostResult(attempts);
  }
  return result;
}
