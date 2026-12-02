import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { StoredHost } from '../../src/hosts.js';
import { checkHealth, checkOptions, fetchViewports, routeUrl, type ClientOptions } from '../../src/http/websnapper.js';
import {
  closedPortUrl, sendJson, sendProxyError, sendWebsnapperError, startFakeWebsnapper, VIEWPORTS_BODY, type FakeWebsnapper,
} from '../helpers/fake-websnapper.js';

const ADDED_AT = '2026-12-02T10:00:00.000Z';
const KEY = 'wsk_0123456789abcdef';
const CLIENT: ClientOptions = { connectTimeoutMs: 1000, timeoutMs: 2000, userAgent: 'wsnap/test' };

let fake: FakeWebsnapper;
let host: StoredHost;

before(async () => {
  fake = await startFakeWebsnapper();
});

beforeEach(() => {
  host = { url: fake.url, key: KEY, addedAt: ADDED_AT };
});

after(async () => {
  await fake.close();
});

describe('routeUrl', () => {
  test('keeps the host\'s path prefix', () => {
    assert.equal(routeUrl({ url: 'https://snap.example.com/prefix', addedAt: ADDED_AT }, '/v1/viewports').href, 'https://snap.example.com/prefix/v1/viewports');
  });

  test('adds a query', () => {
    const url = routeUrl({ url: 'https://snap.example.com', addedAt: ADDED_AT }, '/v1/snapshot', new URLSearchParams({ url: 'https://example.com/?a=1' }));
    assert.equal(url.href, 'https://snap.example.com/v1/snapshot?url=https%3A%2F%2Fexample.com%2F%3Fa%3D1');
  });
});

describe('fetchViewports', () => {
  test('success returns the viewports, sending the key and User-Agent', async () => {
    fake.handle((unusedRequest, response) => sendJson(response, VIEWPORTS_BODY));
    const result = await fetchViewports(host, CLIENT);
    assert.deepEqual(result, { outcome: { kind: 'success' }, viewports: VIEWPORTS_BODY.viewports });
    assert.deepEqual(fake.requests.at(-1), { path: '/v1/viewports', authorization: `Bearer ${KEY}`, userAgent: 'wsnap/test' });
  });

  test('a host without a key sends no Authorization header', async () => {
    fake.handle((unusedRequest, response) => sendJson(response, VIEWPORTS_BODY));
    await fetchViewports({ url: fake.url, addedAt: ADDED_AT }, CLIENT);
    assert.equal(fake.requests.at(-1)?.authorization, undefined);
  });

  test('401 is bad_key, with the server\'s message', async () => {
    fake.handle((unusedRequest, response) => sendWebsnapperError(response, 401, 'unauthorised', 'Unknown or revoked API key.', { 'WWW-Authenticate': 'Bearer' }));
    assert.deepEqual(await fetchViewports(host, CLIENT), { outcome: { kind: 'bad_key', message: 'Unknown or revoked API key.' } });
  });

  test('a proxy 502 without the header is unhealthy', async () => {
    fake.handle((unusedRequest, response) => sendProxyError(response, 502));
    assert.deepEqual(await fetchViewports(host, CLIENT), { outcome: { kind: 'unhealthy', detail: 'HTTP 502 without x-websnapper-error' } });
  });

  test('a page not from websnapper gives no message, even with a <p>', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(404, { 'Content-Type': 'text/html' });
      response.end('<html><p>This domain is for use in examples.</p></html>');
    });
    assert.deepEqual(await fetchViewports(host, CLIENT), { outcome: { kind: 'unhealthy', detail: 'HTTP 404 without x-websnapper-error' } });
  });

  test('an error page cut off in transit keeps the outcome its headers gave', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(403, { 'Content-Type': 'text/html', 'X-Websnapper-Error': 'url_blocked', 'Content-Length': '1000' });
      response.write('<p>That address', () => response.socket?.destroy());
    });
    assert.deepEqual(await fetchViewports(host, CLIENT), { outcome: { kind: 'refused', error: 'url_blocked' } });
  });

  test('line breaks in a server message are flattened', async () => {
    fake.handle((unusedRequest, response) => sendWebsnapperError(response, 401, 'unauthorised', 'Unknown\nor revoked\r\n  key.'));
    assert.deepEqual(await fetchViewports(host, CLIENT), { outcome: { kind: 'bad_key', message: 'Unknown or revoked key.' } });
  });

  test('a viewport without a label is unhealthy', async () => {
    fake.handle((unusedRequest, response) => sendJson(response, { viewports: [{ slug: 'desktop', width: 1920, height: 1080 }] }));
    assert.equal((await fetchViewports(host, CLIENT)).outcome.kind, 'unhealthy');
  });

  test('JSON without a viewports list is unhealthy', async () => {
    fake.handle((unusedRequest, response) => sendJson(response, { hello: 'world' }));
    assert.equal((await fetchViewports(host, CLIENT)).outcome.kind, 'unhealthy');
  });

  test('invalid JSON is unhealthy', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{ not json');
    });
    const result = await fetchViewports(host, CLIENT);
    assert.equal(result.outcome.kind, 'unhealthy');
    assert.match('detail' in result.outcome ? result.outcome.detail : '', /invalid JSON/);
  });

  test('a closed port is unreachable', async () => {
    assert.deepEqual(await fetchViewports({ url: await closedPortUrl(), addedAt: ADDED_AT }, CLIENT), {
      outcome: { kind: 'unreachable', detail: 'ECONNREFUSED' },
    });
  });
});

describe('checkHealth', () => {
  test('200 ok is success', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('ok\n');
    });
    assert.deepEqual(await checkHealth(host, CLIENT), { kind: 'success' });
    assert.equal(fake.requests.at(-1)?.authorization, undefined, '/health needs no key, so none is sent');
  });

  test('websnapper 1.0.2 starting (503 with the header) is busy', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Websnapper-Error': 'unavailable' });
      response.end('starting\n');
    });
    assert.deepEqual(await checkHealth(host, CLIENT), { kind: 'busy' });
  });

  test('an older server starting (503 without the header) is unhealthy', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('starting\n');
    });
    assert.deepEqual(await checkHealth(host, CLIENT), { kind: 'unhealthy', detail: 'HTTP 503 without x-websnapper-error' });
  });

  test('200 with another body is unhealthy', async () => {
    fake.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('hello from another server');
    });
    assert.equal((await checkHealth(host, CLIENT)).kind, 'unhealthy');
  });
});

describe('checkOptions', () => {
  test('caps the overall timeout for checks at 10 s and keeps a lower one', () => {
    assert.equal(checkOptions({ ...CLIENT, timeoutMs: 90000 }).timeoutMs, 10000);
    assert.equal(checkOptions({ ...CLIENT, timeoutMs: 3000 }).timeoutMs, 3000);
  });
});
