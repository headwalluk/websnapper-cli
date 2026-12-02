import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { columns, escapeControlCharacters, formatBytes } from '../src/output.js';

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
});

describe('escapeControlCharacters', () => {
  test('shows escape sequences and other controls as \\xNN, keeping line breaks', () => {
    assert.equal(escapeControlCharacters('red \u001b[31mtext\u0007\nnext\tline\u009b'), 'red \\x1b[31mtext\\x07\nnext\\x09line\\x9b');
  });

  test('leaves ordinary text, including non-ASCII, alone', () => {
    assert.equal(escapeControlCharacters('Café 1920×1080 …'), 'Café 1920×1080 …');
  });
});
