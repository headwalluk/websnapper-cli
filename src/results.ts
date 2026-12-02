import type { CommandResult } from './command.js';
import { ExitCode } from './exit-codes.js';

export const CLI_NAME = 'wsnap';

/** A usage error: exit 1, every problem listed. */
export function usageError(problems: string[]): CommandResult {
  return {
    exitCode: ExitCode.localError,
    data: { error: 'usage', message: problems.join(' '), problems },
    text: [...problems, `Run "${CLI_NAME} help" for usage.`].join('\n'),
  };
}

/** A local error other than usage (config_error, write_error, unknown_host, not_configured): exit 1. */
export function localError(error: string, problems: string[]): CommandResult {
  return {
    exitCode: ExitCode.localError,
    data: { error, message: problems.join(' '), problems },
    text: problems.join('\n'),
  };
}

/** Interrupted by Ctrl-C: exit 130. */
export function interruptedResult(message: string): CommandResult {
  return { exitCode: ExitCode.interrupted, data: { error: 'interrupted', message }, text: message };
}
