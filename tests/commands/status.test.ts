import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { Command, CommandResult } from '../../src/command.js';
import { statusCommand, testCommand } from '../../src/commands/status.js';
import { viewportsCommand } from '../../src/commands/viewports.js';
import { saveStore } from '../../src/config/store.js';
import {
  closedPortUrl, sendJson, sendWebsnapperError, startFakeWebsnapper, VIEWPORTS_BODY, type FakeWebsnapper,
} from '../helpers/fake-websnapper.js';
import { runCommand, TEST_NOW } from '../helpers/run-command.js';

let temporaryDirectory = '';
let configPath = '';
let first: FakeWebsnapper;
let second: FakeWebsnapper;

/** Answers like a healthy websnapper: /health ok, /v1/viewports the presets. */
function healthy(request: IncomingMessage, response: ServerResponse): void {
  if (request.url === '/health') {
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('ok\n');
  } else {
    sendJson(response, VIEWPORTS_BODY);
  }
}

/** Healthy, but the key is refused. */
function badKey(request: IncomingMessage, response: ServerResponse): void {
  if (request.url === '/health') {
    healthy(request, response);
  } else {
    sendWebsnapperError(response, 401, 'unauthorised', 'Unknown or revoked API key.');
  }
}

/** Starting up: /health 503 with the header, as websnapper 1.0.2 sends it. */
function starting(unusedRequest: IncomingMessage, response: ServerResponse): void {
  response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Websnapper-Error': 'unavailable' });
  response.end('starting\n');
}

/** Stores the given host URLs, in order, without keys. */
async function configure(...urls: string[]): Promise<void> {
  await saveStore(configPath, { version: 1, hosts: urls.map((url) => ({ url, addedAt: TEST_NOW.toISOString() })) });
}

/** Runs a command against this file's temp config. */
function run(command: Command, argv: string[] = []): Promise<CommandResult> {
  return runCommand(command, argv, { configPath });
}

before(async () => {
  first = await startFakeWebsnapper();
  second = await startFakeWebsnapper();
});

after(async () => {
  await first.close();
  await second.close();
});

beforeEach(async () => {
  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'wsnap-status-'));
  configPath = path.join(temporaryDirectory, 'wsnap', 'config.json');
  first.requests.length = 0;
  second.requests.length = 0;
  first.handle(healthy);
  second.handle(healthy);
  await configure(first.url, second.url);
});

afterEach(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
});

describe('status', () => {
  test('checks /health then /v1/viewports on every host', async () => {
    const result = await run(statusCommand);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.data, { hosts: [{ host: first.url, state: 'online' }, { host: second.url, state: 'online' }] });
    assert.deepEqual(first.requests.map((request) => request.path), ['/health', '/v1/viewports']);
  });

  test('shows each host\'s state; one online is enough for exit 0', async () => {
    const closed = await closedPortUrl();
    await configure(first.url, second.url, closed);
    first.handle(badKey);
    second.handle(healthy);
    const result = await run(statusCommand);
    assert.equal(result.exitCode, 0);
    const lines = result.text.split('\n');
    assert.equal(lines[0], '3 hosts configured:');
    assert.match(lines[1] ?? '', /^http:\/\/127\.0\.0\.1:\d+ {3}bad key$/);
    assert.match(lines[2] ?? '', /^http:\/\/127\.0\.0\.1:\d+ {3}online$/);
    assert.match(lines[3] ?? '', /^http:\/\/127\.0\.0\.1:\d+ {3}unreachable \(ECONNREFUSED\)$/);
  });

  test('a starting server is busy and its key is not checked', async () => {
    first.handle(starting);
    const result = await run(statusCommand, ['--host', first.url]);
    assert.deepEqual(result.data.hosts, [{ host: first.url, state: 'busy' }]);
    assert.deepEqual(first.requests.map((request) => request.path), ['/health']);
    assert.equal(second.requests.length, 0);
  });

  test('no host online is exit 4, no_host, every state still listed', async () => {
    first.handle(badKey);
    second.handle(starting);
    const result = await run(statusCommand);
    assert.equal(result.exitCode, 4);
    assert.equal(result.data.error, 'no_host');
    assert.deepEqual((result.data.hosts as { state: string }[]).map((host) => host.state), ['bad_key', 'busy']);
  });

  test('no hosts configured is exit 1, not_configured', async () => {
    await configure();
    assert.equal((await run(statusCommand)).data.error, 'not_configured');
  });
});

describe('test', () => {
  test('one online host is OK, exit 0', async () => {
    first.handle(badKey);
    const result = await run(testCommand);
    assert.deepEqual(result, { exitCode: 0, data: { host: second.url }, text: `OK: ${second.url}` });
  });

  test('settles on the first online host without waiting for a slow one', async () => {
    first.handle(() => {
      // Never answers: the test must not wait for this host's timeout.
    });
    const started = Date.now();
    const result = await run(testCommand);
    assert.equal(result.data.host, second.url);
    assert.ok(Date.now() - started < 1000, 'test waited for the silent host');
  });

  test('no working host is one line, exit 4, attempts in --json', async () => {
    first.handle(badKey);
    second.handle(starting);
    const result = await run(testCommand);
    assert.equal(result.exitCode, 4);
    assert.equal(result.text, 'No working host');
    assert.deepEqual((result.data.attempts as { outcome: string }[]).map((attempt) => attempt.outcome), ['bad_key', 'busy']);
  });
});

describe('viewports', () => {
  test('lists the presets of the first host', async () => {
    const result = await run(viewportsCommand);
    assert.deepEqual(result.data, { host: first.url, viewports: VIEWPORTS_BODY.viewports });
    assert.equal(result.text, [`Viewports on ${first.url}:`, 'desktop     Desktop     1920×1080', 'iphone-11   iPhone 11   414×828'].join('\n'));
  });

  test('fails over to the next host', async () => {
    first.handle(badKey);
    assert.equal((await run(viewportsCommand)).data.host, second.url);
  });

  test('every host failing is exit 4', async () => {
    first.handle(badKey);
    second.handle(badKey);
    assert.equal((await run(viewportsCommand)).exitCode, 4);
  });
});
