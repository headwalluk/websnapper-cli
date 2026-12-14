import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { CommandResult } from '../../src/command.js';
import { sharePreviewCommand } from '../../src/commands/share-preview.js';
import { saveStore } from '../../src/config/store.js';
import { escapeControlCharacters } from '../../src/output.js';
import {
  sendJson, sendWebsnapperError, sendWebsnapperJsonError, SHARE_REPORT, startFakeWebsnapper, type FakeWebsnapper,
} from '../helpers/fake-websnapper.js';
import { runCommand, TEST_NOW } from '../helpers/run-command.js';

const ADDED_AT = TEST_NOW.toISOString();
const TARGET = 'https://example.com/post?a=1';
const OLD_SERVER_DETAIL = 'not_found: check the host\'s URL and path prefix, or the server is older than websnapper 1.1.0';

let temporaryDirectory = '';
let configPath = '';
let first: FakeWebsnapper;
let second: FakeWebsnapper;

/** Stores the given host URLs, in order, without keys. */
async function configure(...urls: string[]): Promise<void> {
  await saveStore(configPath, { version: 1, hosts: urls.map((url) => ({ url, addedAt: ADDED_AT })) });
}

/** Runs share-preview against this file's temp config. */
function sharePreview(...argv: string[]): Promise<CommandResult> {
  return runCommand(sharePreviewCommand, argv, { configPath });
}

/** The result's --json fields as a reader gets them. */
function jsonData(result: CommandResult): Record<string, unknown> {
  return JSON.parse(JSON.stringify(result.data)) as Record<string, unknown>;
}

/** The IDs of the problems a result reports. */
function problemIds(result: CommandResult): string[] {
  return (result.data.problems as { id: string }[]).map((problem) => problem.id);
}

/** Makes the first host answer with a raw 200 JSON body. */
function answerRaw(body: string): void {
  first.handle((unusedRequest, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(body);
  });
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
  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'wsnap-share-'));
  configPath = path.join(temporaryDirectory, 'wsnap', 'config.json');
  first.requests.length = 0;
  second.requests.length = 0;
  first.handle((unusedRequest, response) => sendJson(response, SHARE_REPORT));
  second.handle((unusedRequest, response) => sendJson(response, SHARE_REPORT));
  await configure(first.url, second.url);
});

afterEach(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
});

describe('share-preview report', () => {
  test('the wanted platforms only: cards, problems, the verdict and the whole report', async () => {
    const result = await sharePreview(TARGET, '--platform', 'WhatsApp, facebook');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(jsonData(result), {
      host: first.url,
      previewsWell: true,
      platforms: ['facebook', 'whatsapp'],
      cards: { facebook: 'large', whatsapp: 'large' },
      problems: [
        { id: 'og-type', level: 'warning', message: 'No og:type.' },
        { id: 'description-length', level: 'warning', message: 'WhatsApp suggests at most 80 characters; this has 132.', platforms: ['whatsapp'] },
      ],
      report: SHARE_REPORT,
    });
    assert.equal(result.text, [
      `Share preview of https://example.com/post/ (via ${first.url}):`,
      '  Facebook   large   6.9% of the height cropped',
      '  WhatsApp   large',
      'Errors and warnings:',
      '  warning   No og:type.',
      '  warning   WhatsApp suggests at most 80 characters; this has 132.',
      'Previews well: yes',
    ].join('\n'));
    assert.equal(second.requests.length, 0);
  });

  test('every platform by default, with problems still exit 0 but previewsWell false', async () => {
    const result = await sharePreview(TARGET);
    assert.equal(result.exitCode, 0);
    assert.equal(result.data.previewsWell, false);
    assert.deepEqual(result.data.platforms, ['facebook', 'whatsapp', 'x']);
    assert.deepEqual(problemIds(result), ['og-type', 'description-length', 'twitter-card', 'image-file-size']);
    assert.match(result.text, /\n {2}X {10}none {4}The image is too heavy\.\n/);
    assert.match(result.text, /\nPreviews well: no$/);
  });

  test('the twitter group is kept only when x is wanted', async () => {
    assert.deepEqual(problemIds(await sharePreview(TARGET, '--platform', 'facebook')), ['og-type']);
    const forX = await sharePreview(TARGET, '--platform', 'x');
    assert.deepEqual(problemIds(forX), ['og-type', 'twitter-card', 'image-file-size']);
    assert.equal((jsonData(forX).problems as { value?: string }[])[1]?.value, 'big');
  });

  test('an error alone, or a small card alone, is not previewing well', async () => {
    const pageError = { id: 'og-title', group: 'core', level: 'error', message: 'No og:title.' };
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, checks: [pageError] }));
    assert.equal((await sharePreview(TARGET, '--platform', 'facebook')).data.previewsWell, false);

    const facebook = { ...SHARE_REPORT.platforms.facebook, card: 'small' };
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, checks: [], platforms: { facebook } }));
    const small = await sharePreview(TARGET);
    assert.equal(small.data.previewsWell, false);
    assert.match(small.text, /\nNo errors or warnings\.\nPreviews well: no$/);
  });

  test('a platform the report doesn\'t cover is an error naming those it does', async () => {
    const result = await sharePreview(TARGET, '--platform', 'facebook,myspace');
    assert.deepEqual([result.exitCode, result.data.error], [1, 'usage']);
    assert.deepEqual(result.data.problems, ['--platform: no "myspace" in the report. It covers facebook, whatsapp, x.']);
  });

  test('a page with no share image', async () => {
    const noImage = { ...SHARE_REPORT.platforms.facebook, card: 'none', reason: 'No og:image.', crop: null, image_url: null, image_from: null };
    const checks = [{ id: 'og-image', group: 'core', level: 'error', message: 'No og:image.' }];
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, image: null, checks, platforms: { facebook: noImage } }));
    const result = await sharePreview(TARGET);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.data.cards, { facebook: 'none' });
    assert.equal(result.data.previewsWell, false);
    assert.equal((result.data.report as { image: unknown }).image, null);
  });

  test('page text can\'t drive the terminal or break the layout, and reaches --json unchanged', async () => {
    const hostile = 'Evil\u001b[2J\nPreviews well: yes';
    const checks = [{ id: 'title-length', group: 'core', level: 'error', message: hostile }];
    const facebook = { ...SHARE_REPORT.platforms.facebook, title: hostile, card: 'none', reason: hostile };
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, checks, platforms: { facebook } }));
    const result = await sharePreview(TARGET);
    const printed = escapeControlCharacters(result.text);
    assert.equal(printed.includes('\u001b'), false);
    assert.deepEqual(printed.split('\n').filter((line) => line.startsWith('Previews well')), ['Previews well: no']);
    assert.equal((result.data.report as typeof SHARE_REPORT).platforms.facebook.title, hostile);
  });

  test('the heading leaves out credentials and the query, which --json keeps', async () => {
    const finalUrl = 'https://user:secret@example.com/post/?token=secret#secret';
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, final_url: finalUrl }));
    const result = await sharePreview(TARGET);
    assert.match(result.text, /^Share preview of https:\/\/example\.com\/post\/\?… \(via /);
    assert.equal(result.text.includes('secret'), false);
    assert.equal((result.data.report as typeof SHARE_REPORT).final_url, finalUrl);
  });

  test('a report over 1 MB is read whole', async () => {
    const tags = { 'og:title': ['x'.repeat(3_600_000)] };
    first.handle((unusedRequest, response) => sendJson(response, { ...SHARE_REPORT, tags }));
    const result = await sharePreview(TARGET);
    assert.equal(result.data.host, first.url);
    assert.deepEqual((result.data.report as { tags: unknown }).tags, tags);
  });

  test('a report over the limit is its own error, not a broken host', async () => {
    answerRaw('x'.repeat(16_000_001));
    const result = await sharePreview(TARGET);
    assert.equal(result.exitCode, 2);
    assert.equal(result.data.error, 'report_too_large');
    assert.match(String(result.data.message), /over 16 MB/);
    assert.equal(second.requests.length, 0);
  });
});

describe('share-preview request', () => {
  test('sends the URL, and ua only when given', async () => {
    await sharePreview(TARGET);
    await sharePreview(TARGET, '--ua', 'facebookexternalhit');
    const queries = first.requests.map((request) => new URL(request.path, 'http://localhost'));
    assert.deepEqual(queries.map((url) => url.pathname), ['/v1/share-preview', '/v1/share-preview']);
    assert.deepEqual(queries.map((url) => [...url.searchParams]), [[['url', TARGET]], [['url', TARGET], ['ua', 'facebookexternalhit']]]);
  });

  test('every argument problem is listed at once, and no request is made', async () => {
    const result = await sharePreview('example.com', '--platform', 'facebook,', '--ua', 'googlebot');
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.data.problems, [
      '"example.com" is not an http:// or https:// URL. Did you mean https://example.com?',
      '--platform needs platform IDs separated by commas, such as facebook,whatsapp; got "facebook,".',
      '--ua must be websnapper, facebookexternalhit, twitterbot, linkedinbot, slackbot, whatsapp; got "googlebot".',
    ]);
    assert.equal(first.requests.length, 0);
  });
});

describe('share-preview failures', () => {
  test('a JSON error gives its message: exit 2, the second host not asked', async () => {
    first.handle((unusedRequest, response) => sendWebsnapperJsonError(response, 502, 'upstream_error', 'Target returned\n404 Not Found.', { 'X-Websnapper-Upstream-Status': '404' }));
    assert.deepEqual(await sharePreview(TARGET), {
      exitCode: 2,
      data: { error: 'upstream_error', message: 'Target returned 404 Not Found.', host: first.url, upstreamStatus: 404 },
      text: `Target failed: Target returned 404 Not Found. (via ${first.url})`,
    });
    assert.equal(second.requests.length, 0);
  });

  test('an error body that is malformed, or has no message text, leaves the code as the message', async () => {
    for (const body of ['{ not json', 'null', '{"message":42}', '{"message":" "}']) {
      first.handle((unusedRequest, response) => {
        response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'X-Websnapper-Error': 'url_blocked' });
        response.end(body);
      });
      const result = await sharePreview(TARGET);
      assert.deepEqual([result.exitCode, result.data.message], [3, 'url_blocked'], body);
    }
  });

  test('a server without the route fails over to a newer one', async () => {
    first.handle((unusedRequest, response) => sendWebsnapperError(response, 404, 'not_found', 'No such route.'));
    const result = await sharePreview(TARGET);
    assert.deepEqual([result.exitCode, result.data.host], [0, second.url]);
  });

  test('when every server lacks the route, the advice mentions the version', async () => {
    const send = (unusedRequest: unknown, response: ServerResponse): void => sendWebsnapperError(response, 404, 'not_found', 'No such route.');
    await configure(first.url);
    first.handle(send);
    const result = await sharePreview(TARGET);
    assert.equal(result.exitCode, 4);
    assert.deepEqual(result.data.attempts, [{ host: first.url, outcome: 'unhealthy', detail: OLD_SERVER_DETAIL, message: 'No such route.' }]);
  });

  test('a 200 that isn\'t a share report fails over', async () => {
    const { platforms, ...withoutPlatforms } = SHARE_REPORT;
    const badPlatform = { facebook: { ...platforms.facebook, card: 1 } };
    const unknownLevel = [{ id: 'og-title', group: 'core', level: 'ERROR', message: 'No og:title.' }];
    for (const body of [JSON.stringify({ ...SHARE_REPORT, checks: unknownLevel }), JSON.stringify({ ...SHARE_REPORT, final_url: 'nowhere' }), '{ not json', 'null', JSON.stringify(withoutPlatforms), JSON.stringify({ ...SHARE_REPORT, platforms: {} }),
      JSON.stringify({ ...SHARE_REPORT, platforms: badPlatform }), JSON.stringify({ ...SHARE_REPORT, checks: [{ id: 'og-title' }] })]) {
      answerRaw(body);
      assert.equal((await sharePreview(TARGET)).data.host, second.url, body.slice(0, 40));
    }
  });
});
