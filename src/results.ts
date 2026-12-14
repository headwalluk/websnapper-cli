import type { CommandResult } from './command.js';
import { ExitCode } from './exit-codes.js';

export const CLI_NAME = 'wsnap';

/** The client's own --json error codes; docs/json-output.md lists each one. */
export const ClientError = {
  usage: 'usage',
  configError: 'config_error',
  writeError: 'write_error',
  interrupted: 'interrupted',
  unknownHost: 'unknown_host',
  verifyFailed: 'verify_failed',
  noHost: 'no_host',
  reportTooLarge: 'report_too_large',
  notConfigured: 'not_configured',
  unexpectedError: 'unexpected_error',
} as const;

export type ClientErrorCode = (typeof ClientError)[keyof typeof ClientError];

/** A usage error: exit 1, every problem listed. */
export function usageError(problems: string[]): CommandResult {
  return {
    exitCode: ExitCode.localError,
    data: { error: ClientError.usage, message: problems.join(' '), problems },
    text: [...problems, `Run "${CLI_NAME} help" for usage.`].join('\n'),
  };
}

/** A local error other than usage (config_error, write_error, unknown_host, not_configured): exit 1. */
export function localError(error: ClientErrorCode, problems: string[]): CommandResult {
  return {
    exitCode: ExitCode.localError,
    data: { error, message: problems.join(' '), problems },
    text: problems.join('\n'),
  };
}

/** Interrupted by Ctrl-C: exit 130. */
export function interruptedResult(message: string): CommandResult {
  return { exitCode: ExitCode.interrupted, data: { error: ClientError.interrupted, message }, text: message };
}
