import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { Command, CommandResult } from '../../src/command.js';
import { InterruptedError } from '../../src/prompt.js';
import { hostAddCommand, hostListCommand, hostRemoveCommand } from '../../src/commands/host.js';
import type { HostStore } from '../../src/config/store.js';
import { closedPortUrl, sendJson, sendWebsnapperError, startFakeWebsnapper, VIEWPORTS_BODY } from '../helpers/fake-websnapper.js';
import { runCommand, TEST_NOW, type RunOptions } from '../helpers/run-command.js';

const NOW = TEST_NOW;
const LATER = new Date('2026-12-02T12:00:00.000Z');
const KEY = 'wsk_0123456789abcdefa1b2';

let temporaryDirectory = '';
let configPath = '';

/** Runs a host command against this file's temp config. */
function run(command: Command, argv: string[], options: Omit<RunOptions, 'configPath'> = {}): Promise<CommandResult> {
  return runCommand(command, argv, { ...options, configPath });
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
    const result = await run(hostAddCommand, ['snap.example.com', '--key-stdin', '--no-verify'], { stdinText: `${KEY}\n` });
    assert.deepEqual(result, {
      exitCode: 0, data: { host: 'https://snap.example.com', verified: false, replaced: false }, text: 'Configured',
    });
    assert.deepEqual(await storeOnDisk(), {
      version: 1, hosts: [{ url: 'https://snap.example.com', key: KEY, addedAt: NOW.toISOString() }],
    });
  });

  test('nothing is saved once Ctrl-C has been pressed', async () => {
    await assert.rejects(run(hostAddCommand, ['snap.example.com', '--no-key', '--no-verify'], { signal: AbortSignal.abort() }), InterruptedError);
    await assert.rejects(readFile(configPath), { code: 'ENOENT' });
  });

  test('--no-key stores a host for open auth mode', async () => {
    await run(hostAddCommand, ['http://192.0.2.10:8080/', '--no-key', '--no-verify']);
    assert.deepEqual((await storeOnDisk()).hosts, [{ url: 'http://192.0.2.10:8080', addedAt: NOW.toISOString() }]);
  });

  test('empty stdin with --key-stdin means no key', async () => {
    await run(hostAddCommand, ['snap.example.com', '--key-stdin', '--no-verify'], { stdinText: '\n' });
    assert.equal((await storeOnDisk()).hosts[0]?.key, undefined);
  });

  test('hosts keep the order they were added in', async () => {
    await run(hostAddCommand, ['one.example.com', '--no-key', '--no-verify']);
    await run(hostAddCommand, ['two.example.com', '--no-key', '--no-verify']);
    assert.deepEqual((await storeOnDisk()).hosts.map((host) => host.url), ['https://one.example.com', 'https://two.example.com']);
  });

  test('adding a host again replaces its key in place, keeping its position and addedAt', async () => {
    await run(hostAddCommand, ['one.example.com', '--no-key', '--no-verify']);
    await run(hostAddCommand, ['two.example.com', '--no-key', '--no-verify']);
    const result = await run(hostAddCommand, ['https://one.example.com/', '--key-stdin', '--no-verify'], { stdinText: KEY, now: LATER });
    assert.equal(result.data.replaced, true);
    assert.deepEqual((await storeOnDisk()).hosts, [
      { url: 'https://one.example.com', key: KEY, addedAt: NOW.toISOString() },
      { url: 'https://two.example.com', addedAt: NOW.toISOString() },
    ]);
  });

  test('with no terminal and no key flag it refuses rather than waiting on stdin', async () => {
    const result = await run(hostAddCommand, ['snap.example.com', '--no-verify'], { isTTY: false });
    assert.equal(result.exitCode, 1);
    assert.match(result.text, /No terminal to prompt for the API key\. Use --key-stdin .* or --no-key/);
  });

  test('every argument problem is reported at once, before anything is written', async () => {
    const result = await run(hostAddCommand, ['ftp://snap.example.com', '--key-stdin', '--no-key', '--no-verify']);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.data.problems, [
      '"ftp://snap.example.com" must be a host name, or a URL starting http:// or https://.',
      'Use --key-stdin or --no-key, not both.',
    ]);
    await assert.rejects(readFile(configPath), { code: 'ENOENT' });
  });

  test('a key outside the bearer token characters is refused', async () => {
    for (const key of ['wsk_one two', 'wsk_café', 'wsk_a=b']) {
      const result = await run(hostAddCommand, ['snap.example.com', '--key-stdin', '--no-verify'], { stdinText: key });
      assert.equal(result.exitCode, 1, key);
      assert.match(result.text, /^An API key may contain only letters, digits and/, key);
    }
  });
});

describe('host add over plain http://', () => {
  test('a key for a non-loopback http:// host is refused before any prompt', async () => {
    const result = await run(hostAddCommand, ['http://192.0.2.10:8080', '--key-stdin', '--no-verify'], { stdinText: KEY });
    assert.equal(result.exitCode, 1);
    assert.match(result.text, /plain http:\/\/ address, so the API key would cross the network unencrypted/);
    await assert.rejects(readFile(configPath), { code: 'ENOENT' });
  });

  test('--allow-insecure-key stores the opt-in with the key', async () => {
    await run(hostAddCommand, ['http://192.0.2.10:8080', '--key-stdin', '--allow-insecure-key', '--no-verify'], { stdinText: KEY });
    assert.deepEqual((await storeOnDisk()).hosts, [{ url: 'http://192.0.2.10:8080', key: KEY, addedAt: NOW.toISOString(), allowInsecureKey: true }]);
  });

  test('--allow-insecure-key is refused where it means nothing', async () => {
    for (const argv of [['snap.example.com', '--key-stdin'], ['http://192.0.2.10:8080', '--no-key'], ['http://127.0.0.1:8080', '--key-stdin']]) {
      const result = await run(hostAddCommand, [...argv, '--allow-insecure-key', '--no-verify'], { stdinText: KEY });
      assert.match(result.text, /^--allow-insecure-key applies only to/, argv.join(' '));
    }
  });
});

describe('host list', () => {
  test('with no hosts it says so, exit 0', async () => {
    const result = await run(hostListCommand, []);
    assert.deepEqual(result, { exitCode: 0, data: { hosts: [] }, text: 'No hosts configured' });
  });

  test('lists hosts in order with keys masked, never whole', async () => {
    await run(hostAddCommand, ['snap.example.com', '--key-stdin', '--no-verify'], { stdinText: KEY });
    await run(hostAddCommand, ['http://192.0.2.10:8080', '--no-key', '--no-verify']);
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
      await run(hostAddCommand, [host, '--no-key', '--no-verify']);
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

describe('host add verification', () => {
  test('a key the server accepts is saved, verified: true', async () => {
    const fake = await startFakeWebsnapper();
    try {
      fake.handle((unusedRequest, response) => sendJson(response, VIEWPORTS_BODY));
      const result = await run(hostAddCommand, [fake.url, '--key-stdin'], { stdinText: KEY });
      assert.deepEqual(result.data, { host: fake.url, verified: true, replaced: false });
      assert.deepEqual(fake.requests.map((request) => [request.path, request.authorization]), [['/v1/viewports', `Bearer ${KEY}`]]);
      assert.equal((await storeOnDisk()).hosts[0]?.key, KEY);
    } finally {
      await fake.close();
    }
  });

  test('a rejected key is not saved: exit 4, verify_failed, no --no-verify hint', async () => {
    const fake = await startFakeWebsnapper();
    try {
      fake.handle((unusedRequest, response) => sendWebsnapperError(response, 401, 'unauthorised', 'Unknown or revoked API key.'));
      const result = await run(hostAddCommand, [fake.url, '--key-stdin'], { stdinText: KEY });
      assert.equal(result.exitCode, 4);
      assert.deepEqual(result.data, {
        error: 'verify_failed', host: fake.url, outcome: 'bad_key', message: 'Unknown or revoked API key.',
      });
      assert.doesNotMatch(result.text, /--no-verify/);
      await assert.rejects(readFile(configPath), { code: 'ENOENT' });
    } finally {
      await fake.close();
    }
  });

  test('an unreachable host is not saved and the message suggests --no-verify', async () => {
    const result = await run(hostAddCommand, [await closedPortUrl(), '--no-key']);
    assert.equal(result.exitCode, 4);
    assert.equal(result.data.outcome, 'unreachable');
    assert.match(String(result.data.message), /^Not saved\. .*unreachable \(ECONNREFUSED\)$/);
    assert.match(result.text, /^Not saved\. http:\/\/127\.0\.0\.1:\d+: unreachable \(ECONNREFUSED\)\nUse --no-verify to save it anyway\.$/);
    await assert.rejects(readFile(configPath), { code: 'ENOENT' });
  });

  test('a host removed while the check runs stays removed', async () => {
    const fake = await startFakeWebsnapper();
    try {
      await run(hostAddCommand, ['one.example.com', '--no-key', '--no-verify']);
      await run(hostAddCommand, ['two.example.com', '--no-key', '--no-verify']);
      fake.handle((unusedRequest, response) => {
        void run(hostRemoveCommand, ['one.example.com']).then(() => sendJson(response, VIEWPORTS_BODY));
      });
      await run(hostAddCommand, [fake.url, '--no-key']);
      assert.deepEqual((await storeOnDisk()).hosts.map((host) => host.url), ['https://two.example.com', fake.url]);
    } finally {
      await fake.close();
    }
  });

  test('--no-verify saves an unreachable host, verified: false', async () => {
    const url = await closedPortUrl();
    const result = await run(hostAddCommand, [url, '--no-key', '--no-verify']);
    assert.deepEqual(result.data, { host: url, verified: false, replaced: false });
  });
});
