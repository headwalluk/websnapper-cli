import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { columns, escapeControlCharacters, flattenWhitespace, formatBytes } from '../src/output.js';

describe('formatBytes', () => {
  test('decimal units, whole numbers from 10 up, one decimal below', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(999), '999 B');
    assert.equal(formatBytes(1000), '1.0 KB');
    assert.equal(formatBytes(1400), '1.4 KB');
    assert.equal(formatBytes(9960), '10 KB');
    assert.equal(formatBytes(123_456), '123 KB');
    assert.equal(formatBytes(1_400_000), '1.4 MB');
  });
});

describe('columns', () => {
  test('pads every column but the last to its widest cell', () => {
    assert.deepEqual(columns([['a', 'one'], ['long', 'two']]), ['a      one', 'long   two']);
  });

  test('one huge cell is shown whole but doesn\'t pad the other rows to its width', () => {
    const huge = 'x'.repeat(1000);
    assert.deepEqual(columns([['a', 'one'], [huge, 'two']]), [`${'a'.padEnd(60)}   one`, `${huge}   two`]);
  });
});

describe('flattenWhitespace', () => {
  test('puts text on one line, trimmed', () => {
    assert.equal(flattenWhitespace(' one\r\n\ttwo\u2028three  '), 'one two three');
  });
});

describe('escapeControlCharacters', () => {
  test('shows escape sequences and other controls as \\xNN, keeping line breaks', () => {
    assert.equal(escapeControlCharacters('red \u001b[31mtext\u0007\nnext\tline\u009b'), 'red \\x1b[31mtext\\x07\nnext\\x09line\\x9b');
  });

  test('leaves ordinary text, including non-ASCII, alone', () => {
    assert.equal(escapeControlCharacters('Café 1920×1080 …'), 'Café 1920×1080 …');
  });
});
