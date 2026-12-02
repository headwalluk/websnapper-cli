import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const PACKAGE_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs the CLI source through tsx in a child process with an empty WSNAP_ environment. */
function runCli(args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], { env: { PATH: '' } }, (error, stdout, stderr) => {
      resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
    });
  });
}

describe('wsnap', () => {
  test('version prints the package version', async () => {
    const result = await runCli(['version']);
    assert.deepEqual(result, { exitCode: 0, stdout: `${PACKAGE_VERSION}\n`, stderr: '' });
  });

  test('--json version prints one JSON object', async () => {
    const result = await runCli(['version', '--json']);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, exitCode: 0, version: PACKAGE_VERSION });
  });

  test('no command shows help on stdout', async () => {
    const result = await runCli([]);
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /^wsnap \S+: a command-line client/);
  });

  test('an unknown command is a usage error on stderr, exit 1', async () => {
    const result = await runCli(['frobnicate']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Unknown command: frobnicate\./);
  });

  test('--json usage errors list every problem in one object on stdout', async () => {
    const result = await runCli(['--json', '--bogus', '--timeout']);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false, exitCode: 1, error: 'usage', message: 'Unknown option --bogus. --timeout needs a value.',
    });
  });
});
