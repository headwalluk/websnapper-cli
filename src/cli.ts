import { readFileSync } from 'node:fs';
import { parseArgs } from './args.js';
import { ExitCode, type ExitCodeValue } from './exit-codes.js';

const CLI_NAME = 'wsnap';

/** What a command produces: an exit code, the --json fields, and the human text. */
interface CommandResult {
  exitCode: ExitCodeValue;
  data: Record<string, unknown>;
  text: string;
}

/** Reads the package version from package.json, one level above src/ and dist/. */
function packageVersion(): string {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return packageJson.version;
}

/** Lists the commands and global options. */
function helpText(): string {
  return [
    `${CLI_NAME} ${packageVersion()}: a command-line client for websnapper servers.`,
    '',
    `Usage: ${CLI_NAME} [options] <command>`,
    '',
    'Commands:',
    '  help      Show this help.',
    '  version   Show the version.',
    '',
    'Options: --json, -h/--help.',
  ].join('\n');
}

/** Builds a usage-error result. */
function usageError(problems: string[]): CommandResult {
  return {
    exitCode: ExitCode.localError,
    data: { error: 'usage', message: problems.join(' ') },
    text: [...problems, `Run "${CLI_NAME} help" for usage.`].join('\n'),
  };
}

/** Runs the CLI and resolves to the process exit code. */
async function main(argv: string[]): Promise<ExitCodeValue> {
  const args = parseArgs(argv);
  const json = args.flags.has('json');
  const [commandName] = args.words;
  let result: CommandResult;

  if (args.problems.length > 0) {
    result = usageError(args.problems);
  } else if (commandName === undefined || commandName === 'help' || args.flags.has('help')) {
    result = { exitCode: ExitCode.success, data: { usage: helpText() }, text: helpText() };
  } else if (commandName === 'version') {
    result = { exitCode: ExitCode.success, data: { version: packageVersion() }, text: packageVersion() };
  } else {
    result = usageError([`Unknown command: ${commandName}.`]);
  }

  if (json) {
    console.log(JSON.stringify({ ok: result.exitCode === ExitCode.success, exitCode: result.exitCode, ...result.data }));
  } else if (result.text !== '') {
    const write = result.exitCode === ExitCode.success ? console.log : console.error;
    write(result.text);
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

// Never process.exit() here: it drops output still queued for a pipe.
main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = ExitCode.localError;
  });
