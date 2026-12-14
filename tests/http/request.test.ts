import assert from 'node:assert/strict';
import type { LookupFunction } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { NetworkError, readBodyText, request, type RequestOptions } from '../../src/http/request.js';
import { closedPortUrl, startFakeWebsnapper, startSilentServer, type FakeWebsnapper } from '../helpers/fake-websnapper.js';

const SHORT_MS = 200;
const LONG_MS = 5000;

let fake: FakeWebsnapper;

/** Request options against a URL, with test-sized timeouts. */
function options(url: string, overrides: Partial<RequestOptions> = {}): RequestOptions {
  return { url: new URL(url), headers: { 'User-Agent': 'wsnap-test' }, connectTimeoutMs: LONG_MS, timeoutMs: LONG_MS, ...overrides };
}

/** Asserts a promise rejects with a NetworkError carrying detail. */
async function rejectsWithDetail(promise: Promise<unknown>, detail: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof NetworkError, `expected NetworkError, got ${String(error)}`);
    assert.equal(error.detail, detail);
    return true;
  });
}

before(async () => {
  fake = await startFakeWebsnapper();
});

after(async () => {
  await fake.close();
});

describe('request', () => {
  test('resolves at the headers, with the body as a stream, sending the given headers', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end('PNGDATA');
    });
    const response = await request(options(`${fake.url}/v1/snapshot?url=x`, { headers: { Authorization: 'Bearer wsk_test' } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.deepEqual(await readBodyText(response.body, 1024), { text: 'PNGDATA', truncated: false });
    assert.deepEqual(fake.requests.at(-1), { path: '/v1/snapshot?url=x', authorization: 'Bearer wsk_test', userAgent: undefined });
  });

  test('a refused connection is ECONNREFUSED', async () => {
    await rejectsWithDetail(request(options(await closedPortUrl())), 'ECONNREFUSED');
  });

  test('a DNS failure carries its code', async () => {
    const failingLookup: LookupFunction = (hostname, unusedOptions, callback) => {
      callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), '', 4);
    };
    await rejectsWithDetail(request(options('http://nowhere.example.com/', { lookup: failingLookup })), 'ENOTFOUND');
  });

  test('no connection within the connect timeout is connect_timeout', async () => {
    const stalledLookup: LookupFunction = () => undefined;
    const startedAt = Date.now();
    await rejectsWithDetail(request(options('http://stalled.example.com/', { lookup: stalledLookup, connectTimeoutMs: SHORT_MS })), 'connect_timeout');
    assert.ok(Date.now() - startedAt < LONG_MS);
  });

  test('a server that never answers hits the overall timeout', async () => {
    const silent = await startSilentServer();
    try {
      await rejectsWithDetail(request(options(silent.url, { timeoutMs: SHORT_MS })), 'timeout');
    } finally {
      await silent.close();
    }
  });

  test('the overall timeout also covers the body', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.write('partial');
    });
    const response = await request(options(fake.url, { timeoutMs: SHORT_MS }));
    await rejectsWithDetail(readBodyText(response.body, 1024), 'timeout');
  });

  test('a connection dropped mid-body fails the body read', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '1000' });
      response.write('partial', () => response.socket?.destroy());
    });
    const response = await request(options(fake.url));
    await assert.rejects(readBodyText(response.body, 4096), NetworkError);
  });
});

describe('readBodyText', () => {
  test('keeps at most the limit, and says when it cut the body', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('x'.repeat(5000));
    });
    const cut = await request(options(fake.url));
    assert.deepEqual(await readBodyText(cut.body, 4999), { text: 'x'.repeat(4999), truncated: true });
    const whole = await request(options(fake.url));
    assert.deepEqual(await readBodyText(whole.body, 5000), { text: 'x'.repeat(5000), truncated: false });
  });
});
