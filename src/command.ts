import type { Writable } from 'node:stream';
import type { OptionName, ParsedArgs } from './args.js';
import type { Settings } from './config/env.js';
import type { ExitCodeValue } from './exit-codes.js';
import type { ClientOptions } from './http/websnapper.js';
import type { Logger } from './logger.js';
import type { KeyInput } from './prompt.js';

/** What a command produces: an exit code, the --json fields, and the human text. */
export interface CommandResult {
  exitCode: ExitCodeValue;
  data: Record<string, unknown>;
  text: string;
}

export interface CommandContext {
  /** Positional arguments after the command's path. */
  operands: string[];
  args: ParsedArgs;
  settings: Settings;
  /** Timeouts and User-Agent for requests to hosts, from settings. */
  client: ClientOptions;
  stdin: KeyInput;
  /** Where --output - writes the image. */
  stdout: Writable & { isTTY?: boolean };
  stderr: Writable;
  /** Aborted by Ctrl-C; the same signal is in client. */
  signal: AbortSignal;
  logger: Logger;
  now: () => Date;
  /** The running user's uid, for the host store's owner checks; undefined where the OS has none. */
  currentUid: number | undefined;
}

export interface Command {
  path: readonly string[];
  summary: string;
  usage: string;
  /** Options this command accepts beyond the global ones. */
  options: readonly OptionName[];
  run(context: CommandContext): Promise<CommandResult>;
}
