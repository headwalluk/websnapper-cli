import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtemp, readdirSync, readFileSync, rm, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { IMAGE_BYTES, sendImage, startFakeWebsnapper } from './helpers/fake-websnapper.js';

const CLI_PATH = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
/** Absolute, so a child running in another directory still finds tsx. */
const TSX_LOADER = import.meta.resolve('tsx');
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
    const child = execFile(process.execPath, ['--import', TSX_LOADER, CLI_PATH, ...args],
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

  test('-o --json still answers in JSON', async () => {
    const result = await runCli(['capture', 'https://example.test/', '-o', '--json']);
    assert.equal(result.exitCode, 1);
    assert.equal((JSON.parse(result.stdout) as { error: string }).error, 'usage');
  });

  test('--quiet silences success output', async () => {
    const result = await runCli(['-q', 'host', 'remove', 'snap.example.com']);
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
  });
});

const SIGINT_EXIT_CODE = 130;
const PART_FILE_WAIT_MS = 5000;
/** Long enough for the CLI to start and be reading stdin. */
const STARTUP_WAIT_MS = 1500;
const POLL_INTERVAL_MS = 20;

/** True when the directory holds a .part file with content. */
function hasPartWithContent(directory: string): boolean {
  return readdirSync(directory).some((name) => name.endsWith('.part') && existsSync(path.join(directory, name)) && statSync(path.join(directory, name)).size > 0);
}

/** Resolves once a .part file in the directory has content, or rejects after PART_FILE_WAIT_MS. */
async function waitForPart(directory: string): Promise<void> {
  const deadline = Date.now() + PART_FILE_WAIT_MS;
  while (!hasPartWithContent(directory)) {
    if (Date.now() > deadline) {
      throw new Error(`No .part file in ${directory} got any content.`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

describe('wsnap capture', () => {
  test('-o - writes the raw image bytes to stdout and nothing to stderr', async () => {
    const fake = await startFakeWebsnapper();
    try {
      fake.handle((unusedRequest, response) => sendImage(response));
      await runCli(['host', 'add', fake.url, '--no-key', '--no-verify']);
      const result = await new Promise<{ exitCode: number; stdout: Buffer; stderr: string }>((resolve) => {
        execFile(process.execPath, ['--import', TSX_LOADER, CLI_PATH, 'capture', 'https://example.com/', '-o', '-'],
          { env: { PATH: '', WSNAP_CONFIG: configPath }, encoding: 'buffer' },
          (error, stdout, stderr) => {
            resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr: stderr.toString() });
          });
      });
      assert.deepEqual(result, { exitCode: 0, stdout: IMAGE_BYTES, stderr: '' });
    } finally {
      await runCli(['host', 'remove', fake.url]);
      await fake.close();
    }
  });

  test('Ctrl-C while host add waits on stdin exits 130 at once, saving nothing', { timeout: 10_000 }, async () => {
    const child = spawn(process.execPath, ['--import', TSX_LOADER, CLI_PATH, 'host', 'add', 'waiting.example.com', '--key-stdin', '--no-verify'],
      { env: { PATH: '', WSNAP_CONFIG: configPath } });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    await new Promise((resolve) => setTimeout(resolve, STARTUP_WAIT_MS));
    child.kill('SIGINT');
    assert.equal(await exited, SIGINT_EXIT_CODE);
    assert.ok(!(await runCli(['host', 'list'])).stdout.includes('waiting.example.com'));
  });

  test('Ctrl-C mid-download exits 130 and leaves no .part file', async () => {
    const fake = await startFakeWebsnapper();
    const workDirectory = await promisify(mkdtemp)(path.join(temporaryDirectory, 'work-'));
    try {
      fake.handle((unusedRequest, response) => {
        // Half an image, then nothing: the download stalls until interrupted.
        response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '100000' });
        response.write(IMAGE_BYTES);
      });
      await runCli(['host', 'add', fake.url, '--no-key', '--no-verify']);
      const child = spawn(process.execPath, ['--import', TSX_LOADER, CLI_PATH, 'capture', 'https://example.com/', '-o', 'shot.png'],
        { cwd: workDirectory, env: { PATH: '', WSNAP_CONFIG: configPath } });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
      await waitForPart(workDirectory);
      child.kill('SIGINT');
      assert.equal(await exited, SIGINT_EXIT_CODE);
      assert.equal(stderr, 'Interrupted.\n');
      assert.deepEqual(readdirSync(workDirectory), []);
    } finally {
      await runCli(['host', 'remove', fake.url]);
      await fake.close();
    }
  });

  test('--json capture failure is one object: no_host with attempts, exit 4', async () => {
    const fake = await startFakeWebsnapper();
    try {
      await runCli(['host', 'add', fake.url, '--no-key', '--no-verify']);
      await fake.close();
      const result = await runCli(['capture', 'https://example.com/', '--json', '-o', path.join(temporaryDirectory, 'x.png')]);
      assert.equal(result.exitCode, 4);
      assert.deepEqual(JSON.parse(result.stdout), {
        ok: false, exitCode: 4, error: 'no_host', message: 'No working websnapper host.',
        attempts: [{ host: fake.url, outcome: 'unreachable', detail: 'ECONNREFUSED' }],
      });
    } finally {
      await runCli(['host', 'remove', fake.url]);
    }
  });
});
