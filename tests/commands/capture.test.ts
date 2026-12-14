import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { CommandResult } from '../../src/command.js';
import { captureCommand, generatedBaseName } from '../../src/commands/capture.js';
import { saveStore } from '../../src/config/store.js';
import {
  closedPortUrl, IMAGE_BYTES, sendCutOffImage, sendImage, sendWebsnapperError, startFakeWebsnapper, type FakeWebsnapper,
} from '../helpers/fake-websnapper.js';
import { collectingStdout, runCommand, TEST_NOW, type RunOptions } from '../helpers/run-command.js';

const ADDED_AT = TEST_NOW.toISOString();
const TARGET = 'https://example.com/page?a=1';

let temporaryDirectory = '';
let configPath = '';
let first: FakeWebsnapper;
let second: FakeWebsnapper;
const originalDirectory = process.cwd();

/** Stores the given host URLs, in order, without keys. */
async function configure(...urls: string[]): Promise<void> {
  await saveStore(configPath, { version: 1, hosts: urls.map((url) => ({ url, addedAt: ADDED_AT })) });
}

/** Runs capture against this file's temp config, in the temp directory. */
function capture(argv: string[], options: Omit<RunOptions, 'configPath'> = {}): Promise<CommandResult> {
  return runCommand(captureCommand, argv, { ...options, configPath });
}

/** Files left in the temp directory, the config directory aside. */
async function filesLeft(): Promise<string[]> {
  return (await readdir(temporaryDirectory)).filter((name) => name !== 'wsnap').sort();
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
  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'wsnap-capture-'));
  configPath = path.join(temporaryDirectory, 'wsnap', 'config.json');
  process.chdir(temporaryDirectory);
  first.requests.length = 0;
  second.requests.length = 0;
  first.handle((unusedRequest, response) => sendImage(response));
  second.handle((unusedRequest, response) => sendImage(response));
  await configure(first.url, second.url);
});

afterEach(async () => {
  process.chdir(originalDirectory);
  await rm(temporaryDirectory, { recursive: true, force: true });
});

describe('capture success', () => {
  test('--output writes the image, reports the response headers and leaves no .part', async () => {
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.deepEqual(result, {
      exitCode: 0,
      data: {
        host: first.url, path: 'shot.png', bytes: IMAGE_BYTES.length, contentType: 'image/png',
        finalUrl: 'https://example.com/', upstreamStatus: 200, renderMs: 812,
      },
      text: `Screenshot saved as shot.png ${IMAGE_BYTES.length} B`,
    });
    assert.deepEqual(await readFile('shot.png'), IMAGE_BYTES);
    assert.deepEqual(await filesLeft(), ['shot.png']);
    assert.equal(second.requests.length, 0);
  });

  test('every capture option becomes its query parameter', async () => {
    await capture([TARGET, '-o', 'shot.jpg', '--width', '1280', '--full', '--format', 'jpeg', '--quality', '070', '--wait', 'networkidle', '--delay', '500', '--color-scheme', 'dark']);
    const query = new URL(first.requests[0]?.path ?? '', 'http://localhost').searchParams;
    assert.deepEqual([...query], [
      ['url', TARGET], ['width', '1280'], ['quality', '70'], ['delay_ms', '500'], ['full', '1'], ['format', 'jpeg'], ['wait', 'networkidle'],
      ['color_scheme', 'dark'],
    ]);
  });

  test('color_scheme is sent only when asked for, since older servers refuse it', async () => {
    await capture([TARGET, '-o', 'shot.png']);
    assert.deepEqual([...new URL(first.requests[0]?.path ?? '', 'http://localhost').searchParams.keys()], ['url']);
  });

  test('--viewport is passed through', async () => {
    await capture([TARGET, '-o', 'shot.png', '--viewport', 'iphone-11']);
    assert.equal(new URL(first.requests[0]?.path ?? '', 'http://localhost').searchParams.get('viewport'), 'iphone-11');
  });

  test('the temporary file never touches an existing file or follows a symlink', async () => {
    await writeFile('shot.png.part', 'not ours');
    await writeFile('target.txt', 'keep me');
    await symlink('target.txt', 'link.png.part');
    await capture([TARGET, '-o', 'shot.png']);
    await capture([TARGET, '-o', 'link.png']);
    assert.equal(await readFile('shot.png.part', 'utf8'), 'not ours');
    assert.equal(await readFile('target.txt', 'utf8'), 'keep me');
    assert.deepEqual(await filesLeft(), ['link.png', 'link.png.part', 'shot.png', 'shot.png.part', 'target.txt']);
  });

  test('an explicit --output replaces an existing file', async () => {
    await writeFile('shot.png', 'old');
    await capture([TARGET, '-o', 'shot.png']);
    assert.deepEqual(await readFile('shot.png'), IMAGE_BYTES);
  });

  test('a replaced file keeps its permissions, and the .part has them from the start', async () => {
    for (const mode of [0o600, 0o666]) {
      await writeFile('shot.png', 'old');
      await chmod('shot.png', mode);
      const partModes: number[] = [];
      first.handle((unusedRequest, response) => {
        const [partName] = readdirSync(temporaryDirectory).filter((name) => name.endsWith('.part'));
        partModes.push(statSync(path.join(temporaryDirectory, partName ?? '')).mode & 0o777);
        sendImage(response);
      });
      await capture([TARGET, '-o', 'shot.png']);
      assert.deepEqual([...partModes, (await stat('shot.png')).mode & 0o777], [mode, mode]);
    }
  });

  test('a new file gets the default permissions', async () => {
    await writeFile('ordinary.txt', '');
    await capture([TARGET, '-o', 'shot.png']);
    assert.equal((await stat('shot.png')).mode, (await stat('ordinary.txt')).mode);
  });

  test('names close to the filesystem\'s limit work', async () => {
    const longName = `${'x'.repeat(251)}.png`;
    assert.equal((await capture([TARGET, '-o', longName])).exitCode, 0);
    const longHost = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`;
    assert.equal((await capture([`https://${longHost}/`])).exitCode, 0);
  });

  test('without --output the name is generated from the target host, time and image type', async () => {
    const result = await capture([TARGET]);
    const expected = `${generatedBaseName(new URL(TARGET), TEST_NOW)}.png`;
    assert.match(expected, /^wsnap-example\.com-\d{8}-\d{6}\.png$/);
    assert.equal(result.data.path, expected);
    assert.deepEqual(await filesLeft(), [expected]);
  });

  test('a generated name never overwrites: -2, -3 follow', async () => {
    const base = generatedBaseName(new URL(TARGET), TEST_NOW);
    await writeFile(`${base}.png`, 'someone else\'s');
    assert.equal((await capture([TARGET])).data.path, `${base}-2.png`);
    assert.equal((await capture([TARGET])).data.path, `${base}-3.png`);
    assert.equal(await readFile(`${base}.png`, 'utf8'), 'someone else\'s');
    assert.deepEqual(await filesLeft(), [`${base}-2.png`, `${base}-3.png`, `${base}.png`]);
  });

  test('the extension follows the Content-Type', async () => {
    first.handle((unusedRequest, response) => sendImage(response, IMAGE_BYTES, 'image/jpeg'));
    assert.match(String((await capture([TARGET])).data.path), /\.jpg$/);
  });

  test('--output - streams the image to stdout and prints no text', async () => {
    const stdout = collectingStdout();
    const result = await capture([TARGET, '-o', '-'], { stdout: stdout.stream });
    assert.equal(result.exitCode, 0);
    assert.equal(result.text, '');
    assert.equal(result.data.path, '-');
    assert.deepEqual(stdout.bytes(), IMAGE_BYTES);
    assert.deepEqual(await filesLeft(), []);
  });
});

describe('capture failover', () => {
  test('an unreachable first host fails over to the second', async () => {
    await configure(await closedPortUrl(), second.url);
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.exitCode, 0);
    assert.equal(result.data.host, second.url);
  });

  test('busy, rate limited, bad key and a proxy error all fail over', async () => {
    for (const send of [
      (response: Parameters<typeof sendImage>[0]) => sendWebsnapperError(response, 503, 'unavailable', 'All slots busy.', { 'Retry-After': '5' }),
      (response: Parameters<typeof sendImage>[0]) => sendWebsnapperError(response, 429, 'rate_limited', 'Too many requests.'),
      (response: Parameters<typeof sendImage>[0]) => sendWebsnapperError(response, 401, 'unauthorised', 'Unknown key.'),
      (response: Parameters<typeof sendImage>[0]) => {
        response.writeHead(502, { 'Content-Type': 'text/html' });
        response.end('proxy');
      },
    ]) {
      first.handle((unusedRequest, response) => send(response));
      assert.equal((await capture([TARGET, '-o', 'shot.png'])).data.host, second.url);
    }
  });

  test('a target failure stops at once: exit 2, the server\'s message, the second host not asked', async () => {
    first.handle((unusedRequest, response) => sendWebsnapperError(response, 502, 'upstream_error', 'Target returned 404 Not Found.', { 'X-Websnapper-Upstream-Status': '404' }));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.deepEqual(result, {
      exitCode: 2,
      data: { error: 'upstream_error', message: 'Target returned 404 Not Found.', host: first.url, upstreamStatus: 404 },
      text: `Target failed: Target returned 404 Not Found. (via ${first.url})`,
    });
    assert.equal(second.requests.length, 0);
    assert.deepEqual(await filesLeft(), []);
  });

  test('a refused request stops at once: exit 3', async () => {
    first.handle((unusedRequest, response) => sendWebsnapperError(response, 403, 'url_blocked', 'That address is not allowed.'));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.exitCode, 3);
    assert.equal(result.data.error, 'url_blocked');
    assert.equal(second.requests.length, 0);
  });

  test('every host failing is exit 4, no_host, listing each attempt', async () => {
    const closed = await closedPortUrl();
    await configure(closed, second.url);
    second.handle((unusedRequest, response) => sendWebsnapperError(response, 401, 'unauthorised', 'Unknown key.'));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.exitCode, 4);
    assert.deepEqual(result.data, {
      error: 'no_host',
      message: 'No working websnapper host.',
      attempts: [
        { host: closed, outcome: 'unreachable', detail: 'ECONNREFUSED' },
        { host: second.url, outcome: 'bad_key', message: 'Unknown key.' },
      ],
    });
    assert.match(result.text, /^No working websnapper host:\n {2}http:\/\/127\.0\.0\.1:\d+ +unreachable \(ECONNREFUSED\)\n {2}http:\/\/127\.0\.0\.1:\d+ +bad key$/);
    assert.deepEqual(await filesLeft(), []);
  });

  test('when every host only asks to wait, it says so with the soonest Retry-After', async () => {
    first.handle((unusedRequest, response) => sendWebsnapperError(response, 503, 'unavailable', 'Busy.', { 'Retry-After': '30' }));
    second.handle((unusedRequest, response) => sendWebsnapperError(response, 429, 'rate_limited', 'Slow down.', { 'Retry-After': '5' }));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.data.retryAfter, 5);
    assert.match(result.text, /Every host is busy or rate limited\. Try again in 5 s\.$/);
  });

  test('an empty image is a host failure: the next host is tried and no empty file is saved', async () => {
    await writeFile('shot.png', 'previous screenshot');
    first.handle((unusedRequest, response) => sendImage(response, Buffer.alloc(0)));
    second.handle((unusedRequest, response) => sendImage(response, Buffer.alloc(0)));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.exitCode, 4);
    assert.deepEqual((result.data.attempts as { detail: string }[]).map((attempt) => attempt.detail), ['200 with an empty image', '200 with an empty image']);
    assert.equal(await readFile('shot.png', 'utf8'), 'previous screenshot');
  });

  test('a body cut off mid-stream deletes the .part and fails over', async () => {
    first.handle((unusedRequest, response) => sendCutOffImage(response));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.data.host, second.url);
    assert.deepEqual(await readFile('shot.png'), IMAGE_BYTES);
    assert.deepEqual(await filesLeft(), ['shot.png']);
  });

  test('a body cut off on the only host leaves no file at all', async () => {
    await configure(first.url);
    first.handle((unusedRequest, response) => sendCutOffImage(response));
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.equal(result.exitCode, 4);
    assert.match(String((result.data.attempts as { detail: string }[])[0]?.detail), /^body_interrupted: /);
    assert.deepEqual(await filesLeft(), []);
  });

  test('with --output -, a body cut off after bytes reached stdout is not retried: exit 4', async () => {
    first.handle((unusedRequest, response) => sendCutOffImage(response));
    const result = await capture([TARGET, '-o', '-']);
    assert.equal(result.exitCode, 4);
    assert.equal(second.requests.length, 0);
  });

  test('--host uses only that host', async () => {
    const result = await capture([TARGET, '-o', 'shot.png', '--host', second.url]);
    assert.equal(result.data.host, second.url);
    assert.equal(first.requests.length, 0);
  });

  test('an aborted signal stops the capture and leaves no .part', async () => {
    const interruption = new AbortController();
    first.handle((unusedRequest, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '1000' });
      response.write(IMAGE_BYTES, () => interruption.abort());
    });
    const result = await capture([TARGET, '-o', 'shot.png'], { signal: interruption.signal });
    assert.notEqual(result.exitCode, 0);
    assert.equal(second.requests.length, 0);
    assert.deepEqual(await filesLeft(), []);
  });
});

describe('capture refusals made locally', () => {
  test('every argument problem is listed at once, and no request is made', async () => {
    const result = await capture(['example.com', '--width', '0', '--format', 'gif', '--wait', 'idle', '--color-scheme', 'sepia']);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.data.problems, [
      '"example.com" is not an http:// or https:// URL. Did you mean https://example.com?',
      '--width must be a whole number, 1 or more; got "0".',
      '--format must be png, jpeg, webp; got "gif".',
      '--wait must be load, networkidle; got "idle".',
      '--color-scheme must be light, dark; got "sepia".',
      '--width needs --height or --full.',
    ]);
    assert.equal(first.requests.length, 0);
  });

  test('combinations the server would refuse with a 400 are caught first', async () => {
    const problems = async (argv: string[]): Promise<unknown> => (await capture([TARGET, ...argv])).data.problems;
    assert.deepEqual(await problems(['--viewport', 'desktop', '--width', '800', '--height', '600']), ['Use --viewport, or --width with --height or --full; not both.']);
    assert.deepEqual(await problems(['--height', '600']), ['--height needs --width.']);
    assert.deepEqual(await problems(['--format', 'png', '--quality', '80']), ['--quality applies to jpeg and webp only.']);
    assert.deepEqual(await problems(['--quality', '101']), ['--quality must be a whole number, 1 to 100; got "101".']);
    assert.equal(first.requests.length, 0);
  });

  test('--json with --output - is a usage error', async () => {
    const result = await capture([TARGET, '-o', '-', '--json']);
    assert.deepEqual(result.data.problems, ['--json and --output - both write to stdout. Use one.']);
  });

  test('--output - refuses a terminal', async () => {
    const result = await capture([TARGET, '-o', '-'], { stdout: collectingStdout(true).stream });
    assert.equal(result.exitCode, 1);
    assert.match(result.text, /Not writing an image to a terminal/);
  });

  test('an unwritable output path is write_error before any request', async () => {
    await mkdir('folder');
    for (const output of [path.join('missing', 'shot.png'), 'missing/', 'folder', 'folder/', `${'x'.repeat(300)}.png`]) {
      const result = await capture([TARGET, '-o', output]);
      assert.deepEqual([result.exitCode, result.data.error], [1, 'write_error'], output);
    }
    assert.equal(first.requests.length, 0);
  });

  test('no hosts is not_configured, exit 1', async () => {
    await configure();
    const result = await capture([TARGET, '-o', 'shot.png']);
    assert.deepEqual([result.exitCode, result.data.error], [1, 'not_configured']);
    assert.match(result.text, /^Not yet configured\. Add a host with: wsnap host add <host>$/);
  });

  test('an unknown --host is unknown_host, exit 1', async () => {
    const result = await capture([TARGET, '--host', 'nowhere.example.com']);
    assert.deepEqual([result.exitCode, result.data.error], [1, 'unknown_host']);
  });
});
