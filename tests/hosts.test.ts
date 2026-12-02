import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { displayHost, findHost, maskKey, normaliseHostUrl, type StoredHost } from '../src/hosts.js';

const ADDED_AT = '2026-12-02T10:00:00.000Z';

describe('normaliseHostUrl', () => {
  const cases: [string, string][] = [
    ['snap.example.com', 'https://snap.example.com'],
    ['  Snap.Example.COM  ', 'https://snap.example.com'],
    ['snap.example.com:8443', 'https://snap.example.com:8443'],
    ['snap.example.com/websnapper/', 'https://snap.example.com/websnapper'],
    ['https://snap.example.com/', 'https://snap.example.com'],
    ['https://snap.example.com:443', 'https://snap.example.com'],
    ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080'],
    ['HTTP://snap.example.com/prefix//', 'http://snap.example.com/prefix'],
  ];
  for (const [input, expected] of cases) {
    test(`"${input}" becomes ${expected}`, () => {
      assert.deepEqual(normaliseHostUrl(input), { url: expected });
    });
  }

  const refused: [string, RegExp][] = [
    ['', /is not a host name or URL/],
    ['ftp://snap.example.com', /must be a host name, or a URL starting http/],
    ['https://user:secret@snap.example.com', /must not contain a user name or password/],
    ['snap.example.com/?key=1', /must not contain a query string/],
    ['https://snap.example.com/#top', /must not contain a query string or fragment/],
    ['https://', /is not a host name or URL/],
  ];
  for (const [input, pattern] of refused) {
    test(`"${input}" is refused`, () => {
      const result = normaliseHostUrl(input);
      assert.ok('problem' in result);
      assert.match(result.problem, pattern);
    });
  }
});

describe('displayHost', () => {
  test('a plain https URL shows as its host', () => {
    assert.equal(displayHost('https://snap.example.com'), 'snap.example.com');
    assert.equal(displayHost('https://snap.example.com:8443'), 'snap.example.com:8443');
  });

  test('http or a path prefix shows the whole URL', () => {
    assert.equal(displayHost('http://snap.example.com'), 'http://snap.example.com');
    assert.equal(displayHost('https://snap.example.com/prefix'), 'https://snap.example.com/prefix');
  });
});

describe('findHost', () => {
  const hosts: StoredHost[] = [
    { url: 'https://snap.example.com', addedAt: ADDED_AT },
    { url: 'https://shared.example.net/one', addedAt: ADDED_AT },
    { url: 'https://shared.example.net/two', addedAt: ADDED_AT },
    { url: 'http://192.0.2.10:8080', addedAt: ADDED_AT },
  ];

  test('matches by URL in any equivalent form', () => {
    assert.deepEqual(findHost(hosts, 'https://snap.example.com/'), { host: hosts[0] });
    assert.deepEqual(findHost(hosts, 'shared.example.net/two'), { host: hosts[2] });
  });

  test('matches by bare host name, with or without the port', () => {
    assert.deepEqual(findHost(hosts, 'SNAP.example.com'), { host: hosts[0] });
    assert.deepEqual(findHost(hosts, '192.0.2.10'), { host: hosts[3] });
    assert.deepEqual(findHost(hosts, '192.0.2.10:8080'), { host: hosts[3] });
  });

  test('a bare name matching several hosts is refused, listing them', () => {
    const result = findHost(hosts, 'shared.example.net');
    assert.ok('problem' in result);
    assert.match(result.problem, /matches 2 hosts: https:\/\/shared\.example\.net\/one, https:\/\/shared\.example\.net\/two/);
  });

  test('no match says how to list hosts', () => {
    const result = findHost(hosts, 'other.example.org');
    assert.ok('problem' in result);
    assert.match(result.problem, /No configured host matches "other\.example\.org"/);
  });
  test('a bare name matching a root and a path-prefixed host is ambiguous, not the root', () => {
    const pair: StoredHost[] = [
      { url: 'https://snap.example.test', addedAt: ADDED_AT },
      { url: 'https://snap.example.test/second', addedAt: ADDED_AT },
    ];
    assert.match(String((findHost(pair, 'snap.example.test') as { problem: string }).problem), /matches 2 hosts/);
    assert.deepEqual(findHost(pair, 'https://snap.example.test'), { host: pair[0] });
  });
});

describe('maskKey', () => {
  test('shows the prefix and the last four characters', () => {
    assert.equal(maskKey('wsk_0123456789abcdefa1b2'), 'wsk_…a1b2');
  });

  test('a key without a short prefix shows only the last four', () => {
    assert.equal(maskKey('0123456789abcdef'), '…cdef');
  });

  test('a short key shows no suffix, and no prefix either when that would leave under 8 characters hidden', () => {
    assert.equal(maskKey('wsk_abcdefghi'), 'wsk_…');
    assert.equal(maskKey('wsk_abc'), '…');
    assert.equal(maskKey('abc_'), '…');
    assert.equal(maskKey('abc'), '…');
  });
});
