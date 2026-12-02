import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFileSync, rm } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const CLI_PATH = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const PACKAGE_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const KEY = 'wsk_0123456789abcdefa1b2';

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

let temporaryDirectory = '';
let configPath = '';

/** Runs the CLI source through tsx in a child process with only the given environment and stdin. */
function runCli(args: string[], options: { env?: Record<string, string>; stdin?: string } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, ['--import', 'tsx', CLI_PATH, ...args],
      { env: { PATH: '', WSNAP_CONFIG: configPath, ...options.env } },
      (error, stdout, stderr) => {
        resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      });
    child.stdin?.end(options.stdin ?? '');
  });
}

before(async () => {
  temporaryDirectory = await promisify(mkdtemp)(path.join(tmpdir(), 'wsnap-cli-'));
  configPath = path.join(temporaryDirectory, 'wsnap', 'config.json');
});

after(async () => {
  await promisify(rm)(temporaryDirectory, { recursive: true, force: true });
});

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

  test('no command shows help on stdout, listing the host commands', async () => {
    const result = await runCli([]);
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /^wsnap \S+: a command-line client/);
    assert.match(result.stdout, /host add +Add a host/);
  });

  test('help for one command shows its usage', async () => {
    const result = await runCli(['host', 'add', '--help']);
    assert.match(result.stdout, /Usage: wsnap host add <host>/);
  });

  test('an unknown command is a usage error on stderr, exit 1', async () => {
    const result = await runCli(['frobnicate']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Unknown command: frobnicate\./);
  });

  test('a command group alone names its subcommands', async () => {
    const result = await runCli(['host']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^"host" needs a subcommand: add, list, remove; got none\./);
  });

  test('--json usage errors list every problem in one object on stdout', async () => {
    const result = await runCli(['--json', '--bogus', '--timeout']);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      exitCode: 1,
      error: 'usage',
      message: 'Unknown option --bogus. --timeout needs a value.',
      problems: ['Unknown option --bogus.', '--timeout needs a value.'],
    });
  });

  test('an option the command doesn\'t take is a usage error', async () => {
    const result = await runCli(['host', 'list', '--width', '800']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^--width does not apply to "host list"\./);
  });

  test('bad settings are config_error, exit 1, every problem listed', async () => {
    const result = await runCli(['host', 'list', '--json', '--timeout', 'soon'], { env: { WSNAP_LOG_LEVEL: 'loud' } });
    assert.equal(result.exitCode, 1);
    const output = JSON.parse(result.stdout) as { error: string; problems: string[] };
    assert.equal(output.error, 'config_error');
    assert.equal(output.problems.length, 2);
  });

  test('host add with --key-stdin, then host list --json, never shows the key', async () => {
    const added = await runCli(['host', 'add', 'snap.example.com', '--key-stdin', '--no-verify'], { stdin: `${KEY}\n` });
    assert.deepEqual(added, { exitCode: 0, stdout: 'Configured\n', stderr: '' });
    const listed = await runCli(['--json', 'host', 'list']);
    assert.equal(listed.exitCode, 0);
    assert.ok(!listed.stdout.includes(KEY));
    assert.deepEqual((JSON.parse(listed.stdout) as { hosts: { url: string; key: string }[] }).hosts.map((host) => [host.url, host.key]),
      [['https://snap.example.com', 'wsk_…a1b2']]);
  });

  test('host add with no terminal and no key flag fails at once rather than hanging', async () => {
    const result = await runCli(['host', 'add', 'other.example.com']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /No terminal to prompt for the API key/);
  });

  test('--quiet silences success output', async () => {
    const result = await runCli(['-q', 'host', 'remove', 'snap.example.com']);
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
  });
});
