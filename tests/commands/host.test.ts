import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { parseArgs } from '../../src/args.js';
import type { Command, CommandResult } from '../../src/command.js';
import { hostAddCommand, hostListCommand, hostRemoveCommand } from '../../src/commands/host.js';
import type { HostStore } from '../../src/config/store.js';

const NOW = new Date('2026-12-02T10:00:00.000Z');
const LATER = new Date('2026-12-02T12:00:00.000Z');
const KEY = 'wsk_0123456789abcdefa1b2';

let temporaryDirectory = '';
let configPath = '';

interface RunOptions {
  stdinText?: string;
  isTTY?: boolean;
  now?: Date;
}

/** Runs a command in-process the way cli.ts does, against the temp config. */
async function run(command: Command, argv: string[], options: RunOptions = {}): Promise<CommandResult> {
  const args = parseArgs([...command.path, ...argv]);
  assert.deepEqual(args.problems, []);
  const stdin = Object.assign(new PassThrough(), { isTTY: options.isTTY ?? false });
  stdin.end(options.stdinText ?? '');
  return command.run({
    operands: args.words.slice(command.path.length),
    args,
    settings: { configPath, connectTimeoutMs: 5000, timeoutMs: 90000, logLevel: 'warn' },
    stdin,
    stderr: new PassThrough(),
    now: () => options.now ?? NOW,
    currentUid: process.getuid?.(),
  });
}

/** Reads the store file as written. */
async function storeOnDisk(): Promise<HostStore> {
  return JSON.parse(await readFile(configPath, 'utf8')) as HostStore;
}

beforeEach(async () => {
  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'wsnap-host-'));
  configPath = path.join(temporaryDirectory, 'wsnap', 'config.json');
});

afterEach(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
});

describe('host add', () => {
  test('--key-stdin stores the key read from stdin', async () => {
    const result = await run(hostAddCommand, ['snap.example.com', '--key-stdin'], { stdinText: `${KEY}\n` });
    assert.deepEqual(result, {
      exitCode: 0, data: { host: 'https://snap.example.com', verified: false, replaced: false }, text: 'Configured',
    });
    assert.deepEqual(await storeOnDisk(), {
      version: 1, hosts: [{ url: 'https://snap.example.com', key: KEY, addedAt: NOW.toISOString() }],
    });
  });

  test('--no-key stores a host for open auth mode', async () => {
    await run(hostAddCommand, ['http://192.0.2.10:8080/', '--no-key']);
    assert.deepEqual((await storeOnDisk()).hosts, [{ url: 'http://192.0.2.10:8080', addedAt: NOW.toISOString() }]);
  });

  test('empty stdin with --key-stdin means no key', async () => {
    await run(hostAddCommand, ['snap.example.com', '--key-stdin'], { stdinText: '\n' });
    assert.equal((await storeOnDisk()).hosts[0]?.key, undefined);
  });

  test('hosts keep the order they were added in', async () => {
    await run(hostAddCommand, ['one.example.com', '--no-key']);
    await run(hostAddCommand, ['two.example.com', '--no-key']);
    assert.deepEqual((await storeOnDisk()).hosts.map((host) => host.url), ['https://one.example.com', 'https://two.example.com']);
  });

  test('adding a host again replaces its key in place, keeping its position and addedAt', async () => {
    await run(hostAddCommand, ['one.example.com', '--no-key']);
    await run(hostAddCommand, ['two.example.com', '--no-key']);
    const result = await run(hostAddCommand, ['https://one.example.com/', '--key-stdin'], { stdinText: KEY, now: LATER });
    assert.equal(result.data.replaced, true);
    assert.deepEqual((await storeOnDisk()).hosts, [
      { url: 'https://one.example.com', key: KEY, addedAt: NOW.toISOString() },
      { url: 'https://two.example.com', addedAt: NOW.toISOString() },
    ]);
  });

  test('with no terminal and no key flag it refuses rather than waiting on stdin', async () => {
    const result = await run(hostAddCommand, ['snap.example.com'], { isTTY: false });
    assert.equal(result.exitCode, 1);
    assert.match(result.text, /No terminal to prompt for the API key\. Use --key-stdin .* or --no-key/);
  });

  test('every argument problem is reported at once, before anything is written', async () => {
    const result = await run(hostAddCommand, ['ftp://snap.example.com', '--key-stdin', '--no-key']);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.data.problems, [
      '"ftp://snap.example.com" must be a host name, or a URL starting http:// or https://.',
      'Use --key-stdin or --no-key, not both.',
    ]);
    await assert.rejects(readFile(configPath), { code: 'ENOENT' });
  });

  test('a key with spaces inside is refused', async () => {
    const result = await run(hostAddCommand, ['snap.example.com', '--key-stdin'], { stdinText: 'wsk_one two' });
    assert.equal(result.exitCode, 1);
    assert.match(result.text, /must not be empty or contain spaces/);
  });
});

describe('host list', () => {
  test('with no hosts it says so, exit 0', async () => {
    const result = await run(hostListCommand, []);
    assert.deepEqual(result, { exitCode: 0, data: { hosts: [] }, text: 'No hosts configured' });
  });

  test('lists hosts in order with keys masked, never whole', async () => {
    await run(hostAddCommand, ['snap.example.com', '--key-stdin'], { stdinText: KEY });
    await run(hostAddCommand, ['http://192.0.2.10:8080', '--no-key']);
    const result = await run(hostListCommand, []);
    assert.equal(result.text, [
      '2 hosts configured:',
      'snap.example.com         wsk_…a1b2',
      'http://192.0.2.10:8080   (no key)',
    ].join('\n'));
    assert.deepEqual(result.data, {
      hosts: [
        { url: 'https://snap.example.com', key: 'wsk_…a1b2', addedAt: NOW.toISOString() },
        { url: 'http://192.0.2.10:8080', key: null, addedAt: NOW.toISOString() },
      ],
    });
    assert.ok(!JSON.stringify(result).includes(KEY));
  });
});

describe('host remove', () => {
  test('removes a host matched by bare name, keeping the others in order', async () => {
    for (const host of ['one.example.com', 'two.example.com', 'three.example.com']) {
      await run(hostAddCommand, [host, '--no-key']);
    }
    const result = await run(hostRemoveCommand, ['two.example.com']);
    assert.deepEqual(result, { exitCode: 0, data: { host: 'https://two.example.com' }, text: 'Removed two.example.com' });
    assert.deepEqual((await storeOnDisk()).hosts.map((host) => host.url), ['https://one.example.com', 'https://three.example.com']);
  });

  test('an unknown host is exit 1, unknown_host', async () => {
    const result = await run(hostRemoveCommand, ['nowhere.example.com']);
    assert.equal(result.exitCode, 1);
    assert.equal(result.data.error, 'unknown_host');
  });
});
