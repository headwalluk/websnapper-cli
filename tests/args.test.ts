import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseArgs } from '../src/args.js';

describe('parseArgs', () => {
  test('options before and after the command are the same', () => {
    const before = parseArgs(['--output', 'a.png', 'capture', 'https://example.com']);
    const after = parseArgs(['capture', 'https://example.com', '-o', 'a.png']);
    assert.deepEqual(before, after);
    assert.deepEqual(after.words, ['capture', 'https://example.com']);
    assert.equal(after.strings.output, 'a.png');
  });

  test('"-" is a value, for --output to stdout', () => {
    assert.equal(parseArgs(['-o', '-', 'capture', 'https://example.com']).strings.output, '-');
  });

  test('boolean flags, short and long, combined short flags, and --name=value', () => {
    const parsed = parseArgs(['-qh', '--json', '--full', '--width=1280', 'capture']);
    assert.deepEqual([...parsed.flags].sort(), ['full', 'help', 'json', 'quiet']);
    assert.equal(parsed.strings.width, '1280');
    assert.deepEqual(parsed.problems, []);
  });

  test('--no-key and --no-verify are plain flags', () => {
    const parsed = parseArgs(['host', 'add', 'snap.example.com', '--no-key', '--no-verify']);
    assert.deepEqual([...parsed.flags].sort(), ['no-key', 'no-verify']);
  });

  test('words after "--" are positional even when they look like options', () => {
    assert.deepEqual(parseArgs(['capture', '--', '--odd']).words, ['capture', '--odd']);
  });

  test('every problem is reported at once', () => {
    const parsed = parseArgs(['--bogus', '--json=yes', '--host', 'a', '--host', 'b', '--width', '--full', '--timeout']);
    assert.deepEqual(parsed.problems, [
      'Unknown option --bogus.',
      '--json takes no value.',
      '--host is given more than once.',
      '--width needs a value; got option --full. Use --width=--full if that is the value.',
      '--timeout needs a value.',
    ]);
  });
});

describe('an option swallowed as a value', () => {
  test('a boolean flag taken as a missing value still takes effect, so --json still gets JSON', () => {
    const parsed = parseArgs(['capture', 'https://example.test', '-o', '--json']);
    assert.ok(parsed.flags.has('json'));
    assert.equal(parsed.problems.length, 1);
    assert.ok(parseArgs(['--host', '-q']).flags.has('quiet'));
  });
});
