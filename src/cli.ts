import { readFileSync } from 'node:fs';
import { GLOBAL_OPTIONS, givenOptions, parseArgs, type ParsedArgs } from './args.js';
import type { Command, CommandResult } from './command.js';
import { captureCommand } from './commands/capture.js';
import { hostAddCommand, hostListCommand, hostRemoveCommand } from './commands/host.js';
import { sharePreviewCommand } from './commands/share-preview.js';
import { statusCommand, testCommand } from './commands/status.js';
import { viewportsCommand } from './commands/viewports.js';
import { loadSettingsFromEnvironment, SettingsError } from './config/env.js';
import { StoreError } from './config/store.js';
import { ExitCode, type ExitCodeValue } from './exit-codes.js';
import { createLogger } from './logger.js';
import { escapeControlCharacters } from './output.js';
import { InputTooLongError, InterruptedError } from './prompt.js';
import { CLI_NAME, ClientError, interruptedResult, localError, usageError } from './results.js';

const COMMANDS: readonly Command[] = [
  captureCommand, sharePreviewCommand, statusCommand, testCommand, viewportsCommand, hostAddCommand, hostListCommand, hostRemoveCommand,
];
const INTERRUPTED_MESSAGE = 'Interrupted.';

/** Aborted by the first Ctrl-C; requests in flight stop and the command reports exit 130. */
const interruption = new AbortController();
const BUILT_IN_COMMANDS = [
  { name: 'help', summary: 'Show this help, or a command\'s usage.' },
  { name: 'version', summary: 'Show the version.' },
] as const;

/** Reads the package version from package.json, one level above src/ and dist/. */
function packageVersion(): string {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return packageJson.version;
}

/** Finds the command whose path matches the leading words. */
function findCommand(words: readonly string[]): Command | undefined {
  return COMMANDS.find((command) => command.path.every((word, position) => words[position] === word));
}

/** Lists the commands and global options. */
function helpText(): string {
  const entries = [
    ...COMMANDS.map((command) => ({ name: command.path.join(' '), summary: command.summary })),
    ...BUILT_IN_COMMANDS,
  ];
  const width = Math.max(...entries.map((entry) => entry.name.length));
  return [
    `${CLI_NAME} ${packageVersion()}: a command-line client for websnapper servers.`,
    '',
    `Usage: ${CLI_NAME} [options] <command>`,
    '',
    'Commands:',
    ...entries.map((entry) => `  ${entry.name.padEnd(width)}  ${entry.summary}`),
    '',
    'Options for every command: --json, -q/--quiet, -h/--help, --connect-timeout <ms>, --timeout <ms>.',
  ].join('\n');
}

/** Shows help: for one command when words name one, otherwise the full list. */
function showHelp(words: readonly string[]): CommandResult {
  const command = findCommand(words);
  const text = command === undefined ? helpText() : `${command.summary}\n\nUsage: ${command.usage}`;
  return { exitCode: ExitCode.success, data: { usage: text }, text };
}

/** Explains an unmatched command line, naming the subcommands when the first word is a command group. */
function unknownCommandProblem(words: readonly string[]): string {
  const [groupName, subcommandName] = words;
  const subcommands = COMMANDS.filter((command) => command.path.length > 1 && command.path[0] === groupName).map((command) => command.path[1]);
  let problem = `Unknown command: ${words.join(' ')}.`;
  if (subcommands.length > 0) {
    const given = subcommandName === undefined ? 'none' : `"${subcommandName}"`;
    problem = `"${groupName}" needs a subcommand: ${subcommands.join(', ')}; got ${given}.`;
  }
  return problem;
}

/** Options given that the command doesn't accept. */
function inapplicableOptions(command: Command, args: ParsedArgs): string[] {
  return givenOptions(args)
    .filter((option) => !GLOBAL_OPTIONS.includes(option) && !command.options.includes(option))
    .map((option) => `--${option} does not apply to "${command.path.join(' ')}".`);
}

/** Writes unexpected errors, with their stack, to stderr. */
const crashLogger = createLogger({ level: 'warn', tag: CLI_NAME });

/** Maps an error thrown by a command to its result; an unexpected one is logged and becomes unexpected_error. */
function errorResult(error: unknown): CommandResult {
  let result: CommandResult;
  if (error instanceof SettingsError) {
    result = localError(ClientError.configError, error.problems);
  } else if (error instanceof StoreError) {
    result = localError(error.code, error.problems);
  } else if (error instanceof InputTooLongError) {
    result = usageError([error.message]);
  } else if (error instanceof InterruptedError) {
    result = interruptedResult(error.message);
  } else {
    crashLogger.error('Unexpected error', { error });
    result = localError(ClientError.unexpectedError, [`Unexpected error: ${(error as Error).message}`]);
  }
  return result;
}

/** Loads settings and runs one command, turning expected errors into results. */
async function runCommand(command: Command, args: ParsedArgs): Promise<CommandResult> {
  let result: CommandResult;
  try {
    const settings = loadSettingsFromEnvironment({ connectTimeoutMs: args.strings['connect-timeout'], timeoutMs: args.strings.timeout });
    result = await command.run({
      operands: args.words.slice(command.path.length),
      args,
      settings,
      client: {
        connectTimeoutMs: settings.connectTimeoutMs,
        timeoutMs: settings.timeoutMs,
        userAgent: `${CLI_NAME}/${packageVersion()}`,
        signal: interruption.signal,
      },
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
      signal: interruption.signal,
      logger: createLogger({ level: settings.logLevel, tag: CLI_NAME }),
      now: () => new Date(),
      currentUid: process.getuid?.(),
    });
  } catch (error) {
    result = errorResult(error);
  }
  // Whatever an interrupted command made of its aborted requests, Ctrl-C is what happened.
  if (interruption.signal.aborted && result.exitCode !== ExitCode.success) {
    result = interruptedResult(INTERRUPTED_MESSAGE);
  }
  return result;
}

/** Runs the CLI and resolves to the process exit code. */
async function main(argv: string[]): Promise<ExitCodeValue> {
  const args = parseArgs(argv);
  const json = args.flags.has('json');
  const quiet = args.flags.has('quiet');
  const [commandName] = args.words;
  const command = findCommand(args.words);
  let result: CommandResult;

  if (args.problems.length > 0) {
    result = usageError(args.problems);
  } else if (commandName === undefined || commandName === 'help') {
    result = showHelp(args.words.slice(1));
  } else if (commandName === 'version') {
    result = { exitCode: ExitCode.success, data: { version: packageVersion() }, text: packageVersion() };
  } else if (command === undefined) {
    result = usageError([unknownCommandProblem(args.words)]);
  } else if (args.flags.has('help')) {
    result = showHelp(command.path);
  } else if (inapplicableOptions(command, args).length > 0) {
    result = usageError(inapplicableOptions(command, args));
  } else {
    result = await runCommand(command, args);
  }

  const succeeded = result.exitCode === ExitCode.success;
  if (json) {
    console.log(JSON.stringify({ ok: succeeded, exitCode: result.exitCode, ...result.data }));
  } else if (result.text !== '' && !(succeeded && quiet)) {
    const write = succeeded ? console.log : console.error;
    write(escapeControlCharacters(result.text));
  }
  return result.exitCode;
}

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') {
    // stdout's reader has gone (| head): nothing more can be delivered, so exit at once.
    process.exit(ExitCode.brokenPipe);
  }
  throw error;
});

// once: a second Ctrl-C gets the default behaviour and ends the process, should a command not stop.
process.once('SIGINT', () => {
  interruption.abort();
});

// Never process.exit() here: it drops output still queued for a pipe.
main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = ExitCode.localError;
  });
