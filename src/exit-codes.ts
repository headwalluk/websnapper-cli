/** Exit codes: part of the public contract, never renumbered. */
export const ExitCode = {
  success: 0,
  /** Usage or local error: bad arguments, no hosts configured, unreadable config, unwritable output. */
  localError: 1,
  /** websnapper reached the target and the target failed (502/504). */
  targetFailed: 2,
  /** websnapper refused the request: invalid parameters or URL policy (400/403). */
  refused: 3,
  /** No working websnapper host. */
  noHost: 4,
  /** SIGINT, 128 + 2. */
  interrupted: 130,
  /** stdout closed by its reader (EPIPE), 128 + SIGPIPE. */
  brokenPipe: 141,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];
