import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { parseArgs } from '../../src/args.js';
import type { Command, CommandResult } from '../../src/command.js';
import { createLogger } from '../../src/logger.js';

export const TEST_NOW = new Date('2026-12-02T10:00:00.000Z');

export interface RunOptions {
  configPath: string;
  stdinText?: string;
  isTTY?: boolean;
  /** Receives what the command writes to stdout; defaults to a sink that discards it. */
  stdout?: Writable & { isTTY?: boolean };
  now?: Date;
  signal?: AbortSignal;
}

/** A stdout stand-in that keeps every byte written to it. */
export function collectingStdout(isTTY = false): { stream: Writable & { isTTY: boolean }; bytes: () => Buffer } {
  const chunks: Buffer[] = [];
  const stream = Object.assign(new Writable({
    write(chunk: Buffer, unusedEncoding, callback) {
      chunks.push(chunk);
      callback();
    },
  }), { isTTY });
  return { stream, bytes: () => Buffer.concat(chunks) };
}

/** Runs a command in-process the way cli.ts does, with short timeouts and a temp config. */
export async function runCommand(command: Command, argv: string[], options: RunOptions): Promise<CommandResult> {
  const args = parseArgs([...command.path, ...argv]);
  assert.deepEqual(args.problems, []);
  const stdin = Object.assign(new PassThrough(), { isTTY: options.isTTY ?? false });
  stdin.end(options.stdinText ?? '');
  const signal = options.signal ?? new AbortController().signal;
  return command.run({
    operands: args.words.slice(command.path.length),
    args,
    settings: { configPath: options.configPath, connectTimeoutMs: 5000, timeoutMs: 90000, logLevel: 'warn' },
    client: { connectTimeoutMs: 1000, timeoutMs: 2000, userAgent: 'wsnap/test', signal },
    stdin,
    stdout: options.stdout ?? collectingStdout().stream,
    stderr: new PassThrough(),
    signal,
    logger: createLogger({ level: 'warn', tag: 'test' }),
    now: () => options.now ?? TEST_NOW,
    currentUid: process.getuid?.(),
  });
}
