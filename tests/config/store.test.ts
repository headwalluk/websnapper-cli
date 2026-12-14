import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { emptyStore, loadStore, parseStore, permissionProblems, saveStore, StoreError, type HostStore } from '../../src/config/store.js';

const CURRENT_UID = process.getuid?.();
const OTHER_UID = 4242;
const SOURCE = 'config.json';
const STORE: HostStore = {
  version: 1,
  hosts: [
    { url: 'https://snap.example.com', key: 'wsk_0123456789abcdef', addedAt: '2026-12-02T10:00:00.000Z' },
    { url: 'http://192.0.2.10:8080/prefix', addedAt: '2026-12-02T11:00:00.000Z' },
  ],
};

/** Runs a function expected to throw StoreError and returns the error. */
async function storeErrorFrom(work: () => unknown): Promise<StoreError> {
  let caught: unknown;
  try {
    await work();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof StoreError, `expected StoreError, got ${String(caught)}`);
  return caught;
}

describe('parseStore', () => {
  test('a valid store round-trips', () => {
    assert.deepEqual(parseStore(JSON.stringify(STORE), SOURCE), STORE);
  });

  test('invalid JSON is one problem', async () => {
    const error = await storeErrorFrom(() => parseStore('{ "version": 1,', SOURCE));
    assert.equal(error.problems.length, 1);
    assert.match(error.problems[0] ?? '', /^config\.json is not valid JSON( at line \d+, column \d+)?\.$/);
  });

  test('a JSON error never quotes the file, so a key can\'t leak into the message', async () => {
    const error = await storeErrorFrom(() => parseStore('{"version":1,"hosts":[{"url":"https://a.example","key": wsk_secretvalue}]}', SOURCE));
    assert.doesNotMatch(error.problems.join(' '), /secretvalue/);
  });

  test('a key on a plain http:// host needs allowInsecureKey, except on loopback', async () => {
    const store = (url: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
      version: 1, hosts: [{ url, key: 'wsk_abc', addedAt: '2026-12-02T10:00:00Z', ...extra }],
    });
    const error = await storeErrorFrom(() => parseStore(store('http://192.0.2.10:8080'), SOURCE));
    assert.match(error.problems[0] ?? '', /would receive its API key unencrypted over http:\/\/\. Use https:\/\/, or add it again with --allow-insecure-key\.$/);
    assert.equal(parseStore(store('http://192.0.2.10:8080', { allowInsecureKey: true }), SOURCE).hosts[0]?.allowInsecureKey, true);
    assert.equal(parseStore(store('http://127.0.0.1:8080'), SOURCE).hosts.length, 1);
    assert.equal(parseStore(store('http://localhost:8080'), SOURCE).hosts.length, 1);
  });

  test('a newer format version gets its own message, before any other check', async () => {
    const error = await storeErrorFrom(() => parseStore(JSON.stringify({ version: 2, hosts: 'later', selection: 'round-robin' }), SOURCE));
    assert.deepEqual(error.problems, [
      'config.json was written by a newer wsnap (format version 2; this one reads 1). Upgrade wsnap.',
    ]);
  });

  test('every problem is reported at once', async () => {
    const error = await storeErrorFrom(() => parseStore(JSON.stringify({
      version: 0,
      extra: true,
      hosts: [
        { url: 'snap.example.com', key: 'has space', addedAt: 'yesterday', colour: 'blue' },
        'not an object',
        { url: 'https://snap.example.com', addedAt: '2026-12-02T10:00:00Z' },
        { url: 'https://snap.example.com', addedAt: '2026-12-02T10:00:00Z' },
      ],
    }), SOURCE));
    assert.deepEqual(error.problems, [
      'config.json has an unknown field "extra".',
      'config.json: version must be 1; got 0.',
      'config.json: hosts[0] has an unknown field "colour".',
      'config.json: hosts[0].url must be a normalised http or https URL; got "snap.example.com".',
      'config.json: hosts[0].key: An API key may contain only letters, digits and - . _ ~ + /, with any = at the end.',
      'config.json: hosts[0].addedAt must be an ISO 8601 time; got "yesterday".',
      'config.json: hosts[1] must be an object.',
      'config.json: hosts[3] repeats https://snap.example.com.',
    ]);
    assert.equal(error.code, 'config_error');
  });
});

describe('permissionProblems', () => {
  const USER_UID = 1000;

  test('a 0600 file owned by the user in the user\'s directory is fine', () => {
    assert.deepEqual(permissionProblems('/home/example/.config/wsnap/config.json', { uid: USER_UID, mode: 0o100600 }, { uid: USER_UID, mode: 0o40700 }, USER_UID), []);
  });

  test('a file anyone else can access is refused, naming chmod 600', () => {
    const problems = permissionProblems('/srv/wsnap/config.json', { uid: USER_UID, mode: 0o100640 }, { uid: USER_UID, mode: 0o40700 }, USER_UID);
    assert.deepEqual(problems, ['/srv/wsnap/config.json is accessible to other users (mode 0640) and holds API keys. Run: chmod 600 /srv/wsnap/config.json']);
  });

  test('a file and directory owned by another user (after sudo) are refused, naming chown', () => {
    const problems = permissionProblems('/srv/wsnap/config.json', { uid: 0, mode: 0o100600 }, { uid: 0, mode: 0o40700 }, USER_UID);
    assert.deepEqual(problems, [
      '/srv/wsnap belongs to another user (uid 0), not you (uid 1000). If it was created with sudo, run: sudo chown -R 1000 /srv/wsnap',
      '/srv/wsnap/config.json belongs to another user (uid 0), not you (uid 1000). If it was created with sudo, run: sudo chown 1000 /srv/wsnap/config.json',
    ]);
  });

  test('a directory other users can write to is refused, file or no file', () => {
    const directory = { uid: USER_UID, mode: 0o40775 };
    const message = '/srv/wsnap can be changed by other users (mode 0775), who could replace the store. Run: chmod 700 /srv/wsnap';
    assert.deepEqual(permissionProblems('/srv/wsnap/config.json', { uid: USER_UID, mode: 0o100600 }, directory, USER_UID), [message]);
    assert.deepEqual(permissionProblems('/srv/wsnap/config.json', undefined, directory, USER_UID), [message]);
  });

  test('ownership is not checked where the OS has no uid', () => {
    assert.deepEqual(permissionProblems('/srv/config.json', { uid: 0, mode: 0o100600 }, { uid: 0, mode: 0o40700 }, undefined), []);
  });
});

describe('loadStore and saveStore', () => {
  let temporaryDirectory = '';
  let configPath = '';

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'wsnap-store-'));
    configPath = path.join(temporaryDirectory, 'nested', 'wsnap', 'config.json');
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  test('a missing file is an empty store', async () => {
    assert.deepEqual(await loadStore(configPath, CURRENT_UID), emptyStore());
  });

  test('save creates a 0700 directory and a 0600 file, and load reads it back', async () => {
    await saveStore(configPath, STORE);
    assert.equal((await stat(path.dirname(configPath))).mode & 0o777, 0o700);
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
    assert.deepEqual(await loadStore(configPath, CURRENT_UID), STORE);
    assert.deepEqual(await readdir(path.dirname(configPath)), ['config.json']);
  });

  test('save replaces an existing file whole', async () => {
    await saveStore(configPath, STORE);
    await saveStore(configPath, emptyStore());
    assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), emptyStore());
  });

  test('a group-readable file is refused', async () => {
    await saveStore(configPath, STORE);
    await chmod(configPath, 0o644);
    const error = await storeErrorFrom(() => loadStore(configPath, CURRENT_UID));
    assert.match(error.problems[0] ?? '', /mode 0644.*chmod 600/);
  });

  test('a symlink at the store\'s path is not followed', async () => {
    await saveStore(configPath, STORE);
    const realPath = path.join(temporaryDirectory, 'elsewhere.json');
    await rename(configPath, realPath);
    await symlink(realPath, configPath);
    const error = await storeErrorFrom(() => loadStore(configPath, CURRENT_UID));
    assert.match(error.problems[0] ?? '', /is a symbolic link, which wsnap does not follow/);
  });

  test('a FIFO at the store\'s path is refused rather than waited on', { timeout: 5000 }, async () => {
    await mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
    execFileSync('mkfifo', ['-m', '600', configPath]);
    const error = await storeErrorFrom(() => loadStore(configPath, CURRENT_UID));
    assert.match(error.problems[0] ?? '', /is not a regular file/);
  });

  test('a store directory other users can write to is refused even before the file exists', async () => {
    await mkdir(path.dirname(configPath), { recursive: true });
    await chmod(path.dirname(configPath), 0o777);
    const error = await storeErrorFrom(() => loadStore(configPath, CURRENT_UID));
    assert.match(error.problems[0] ?? '', /can be changed by other users \(mode 0777\).*chmod 700/);
  });

  test('a file owned by someone else is refused', async () => {
    await saveStore(configPath, STORE);
    const error = await storeErrorFrom(() => loadStore(configPath, OTHER_UID));
    assert.equal(error.problems.length, 2);
    assert.match(error.problems[1] ?? '', /belongs to another user/);
  });

  test('a write that fails leaves no temp file and reports write_error', async () => {
    const blockingFile = path.join(temporaryDirectory, 'not-a-directory');
    await writeFile(blockingFile, '');
    const error = await storeErrorFrom(() => saveStore(path.join(blockingFile, 'config.json'), STORE));
    assert.equal(error.code, 'write_error');
    assert.match(error.problems[0] ?? '', /^Cannot write /);
    assert.deepEqual(await readdir(temporaryDirectory), ['not-a-directory']);
  });
});
