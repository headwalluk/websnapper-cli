import assert from 'node:assert/strict';
import type { IncomingHttpHeaders } from 'node:http';
import { describe, test } from 'node:test';
import {
  classifyNetworkError, classifyResponse, describeOutcome, errorPageMessage, isFailover, outcomeFields, type Expected, type Outcome,
} from '../../src/http/classify.js';
import { NetworkError } from '../../src/http/request.js';

const HTML = { 'content-type': 'text/html; charset=utf-8' };

/** Headers for a websnapper error. */
function websnapperError(code: string, extra: IncomingHttpHeaders = {}): IncomingHttpHeaders {
  return { ...HTML, 'x-websnapper-error': code, ...extra };
}

interface Row {
  name: string;
  status: number;
  headers: IncomingHttpHeaders;
  expected?: Expected;
  outcome: Outcome;
  failover: boolean;
}

/** One case per row of the response classification table. */
const ROWS: Row[] = [
  { name: 'any status without the header (proxy 502)', status: 502, headers: HTML,
    outcome: { kind: 'unhealthy', detail: 'HTTP 502 without x-websnapper-error' }, failover: true },
  { name: 'any status without the header (proxy 503)', status: 503, headers: HTML,
    outcome: { kind: 'unhealthy', detail: 'HTTP 503 without x-websnapper-error' }, failover: true },
  { name: '200 with an image type', status: 200, headers: { 'content-type': 'image/webp' },
    outcome: { kind: 'success' }, failover: false },
  { name: '200 with JSON where JSON is expected', status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, expected: 'json',
    outcome: { kind: 'success' }, failover: false },
  { name: '200 with text where text is expected', status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, expected: 'text',
    outcome: { kind: 'success' }, failover: false },
  { name: '200 with another type (captive portal)', status: 200, headers: HTML,
    outcome: { kind: 'unhealthy', detail: '200 with Content-Type "text/html"' }, failover: true },
  { name: '200 with an image where JSON is expected', status: 200, headers: { 'content-type': 'image/png' }, expected: 'json',
    outcome: { kind: 'unhealthy', detail: '200 with Content-Type "image/png"' }, failover: true },
  { name: '401 unauthorised', status: 401, headers: websnapperError('unauthorised'),
    outcome: { kind: 'bad_key' }, failover: true },
  { name: '429 rate_limited with Retry-After', status: 429, headers: websnapperError('rate_limited', { 'retry-after': '30' }),
    outcome: { kind: 'rate_limited', retryAfter: 30 }, failover: true },
  { name: '503 unavailable with Retry-After', status: 503, headers: websnapperError('unavailable', { 'retry-after': '5' }),
    outcome: { kind: 'busy', retryAfter: 5 }, failover: true },
  { name: '503 unavailable without Retry-After (/health starting)', status: 503, headers: websnapperError('unavailable'),
    outcome: { kind: 'busy' }, failover: true },
  { name: '500 internal_error', status: 500, headers: websnapperError('internal_error'),
    outcome: { kind: 'unhealthy', detail: 'HTTP 500 internal_error' }, failover: true },
  { name: '502 upstream_error', status: 502, headers: websnapperError('upstream_error', { 'x-websnapper-upstream-status': '404' }),
    outcome: { kind: 'target_failed', error: 'upstream_error', upstreamStatus: 404 }, failover: false },
  { name: '504 upstream_timeout', status: 504, headers: websnapperError('upstream_timeout'),
    outcome: { kind: 'target_failed', error: 'upstream_timeout' }, failover: false },
  { name: '400 invalid_request', status: 400, headers: websnapperError('invalid_request'),
    outcome: { kind: 'refused', error: 'invalid_request' }, failover: false },
  { name: '403 url_blocked', status: 403, headers: websnapperError('url_blocked'),
    outcome: { kind: 'refused', error: 'url_blocked' }, failover: false },
  { name: '404 not_found (wrong path prefix)', status: 404, headers: websnapperError('not_found'),
    outcome: { kind: 'unhealthy', detail: 'not_found: check the host\'s URL and path prefix' }, failover: true },
  { name: '405 method_not_allowed', status: 405, headers: websnapperError('method_not_allowed'),
    outcome: { kind: 'unhealthy', detail: 'method_not_allowed: check the host\'s URL and path prefix' }, failover: true },
  { name: 'an unknown code with the header', status: 418, headers: websnapperError('teapot'),
    outcome: { kind: 'unhealthy', detail: 'HTTP 418 teapot' }, failover: true },
];

describe('classifyResponse', () => {
  for (const row of ROWS) {
    test(`${row.name} → ${row.outcome.kind}, failover ${row.failover ? 'yes' : 'no'}`, () => {
      const outcome = classifyResponse(row.status, row.headers, row.expected ?? 'image');
      assert.deepEqual(outcome, row.outcome);
      assert.equal(isFailover(outcome), row.failover);
    });
  }

  test('a Retry-After that isn\'t whole seconds is ignored', () => {
    assert.deepEqual(classifyResponse(503, websnapperError('unavailable', { 'retry-after': 'Wed, 02 Dec 2026 13:00:00 GMT' }), 'image'), { kind: 'busy' });
  });
});

describe('classifyNetworkError', () => {
  test('before the headers: unreachable with the errno code, failover', () => {
    const outcome = classifyNetworkError(new NetworkError('ECONNREFUSED', 'refused'), false);
    assert.deepEqual(outcome, { kind: 'unreachable', detail: 'ECONNREFUSED' });
    assert.equal(isFailover(outcome), true);
  });

  test('during the body: unreachable, body_interrupted', () => {
    assert.deepEqual(classifyNetworkError(new NetworkError('timeout', 'slow'), true), { kind: 'unreachable', detail: 'body_interrupted: timeout' });
  });
});

describe('errorPageMessage', () => {
  test('extracts and unescapes the first <p>', () => {
    const html = '<!doctype html>\n<title>400 Bad Request</title>\n<h1>400 Bad Request</h1>\n<p>width must be &lt;= 3840 &amp; &quot;full&quot; isn&#39;t 2.</p>\n';
    assert.equal(errorPageMessage(html), 'width must be <= 3840 & "full" isn\'t 2.');
  });

  test('a page without <p> gives undefined', () => {
    assert.equal(errorPageMessage('<html><h1>502 Proxy Error</h1></html>'), undefined);
  });
});

describe('describeOutcome and outcomeFields', () => {
  test('human descriptions', () => {
    assert.equal(describeOutcome({ kind: 'success' }), 'online');
    assert.equal(describeOutcome({ kind: 'busy', retryAfter: 5 }), 'busy (retry after 5 s)');
    assert.equal(describeOutcome({ kind: 'unreachable', detail: 'ECONNREFUSED' }), 'unreachable (ECONNREFUSED)');
    assert.equal(describeOutcome({ kind: 'bad_key' }), 'bad key');
  });

  test('JSON fields include only what the outcome has', () => {
    assert.deepEqual(outcomeFields({ kind: 'rate_limited', retryAfter: 30, message: 'Slow down.' }), { retryAfter: 30, message: 'Slow down.' });
    assert.deepEqual(outcomeFields({ kind: 'success' }), {});
  });
});
