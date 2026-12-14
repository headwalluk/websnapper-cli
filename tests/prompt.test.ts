import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';
import { applyKeystrokes, InputTooLongError, InterruptedError, readAllInput, readHiddenLine, type KeyInput } from '../src/prompt.js';

const NEVER_ABORTED = new AbortController().signal;
const START = { text: '', done: false, interrupted: false };

/** A fake TTY stdin recording raw-mode changes. */
function fakeTerminal(): { input: KeyInput & PassThrough; rawModes: boolean[] } {
  const rawModes: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (mode: boolean) => rawModes.push(mode),
  });
  return { input, rawModes };
}

/** A writable that collects what is written to it. */
function collector(): { stream: PassThrough; written: () => string } {
  const stream = new PassThrough();
  const chunks: string[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  return { stream, written: () => chunks.join('') };
}

describe('applyKeystrokes', () => {
  test('Enter finishes the line and ignores what follows', () => {
    assert.deepEqual(applyKeystrokes(START, 'wsk_abc\rmore'), { text: 'wsk_abc', done: true, interrupted: false });
  });

  test('Backspace and Delete remove the last character', () => {
    assert.equal(applyKeystrokes(START, 'abcd\u007f\bx').text, 'abx');
    assert.equal(applyKeystrokes(START, '\u007f').text, '');
  });

  test('Ctrl-C interrupts', () => {
    assert.deepEqual(applyKeystrokes(START, 'ab\u0003'), { text: 'ab', done: false, interrupted: true });
  });

  test('Ctrl-D finishes the line', () => {
    assert.equal(applyKeystrokes(START, 'ab\u0004').done, true);
  });

  test('an arrow key\'s escape sequence and other control characters are dropped', () => {
    assert.equal(applyKeystrokes(applyKeystrokes(START, 'ab\t'), '\u001b[A').text, 'ab');
  });

  test('input split over chunks accumulates', () => {
    assert.equal(applyKeystrokes(applyKeystrokes(START, 'wsk_'), '123\r').text, 'wsk_123');
  });
});

describe('readHiddenLine', () => {
  test('writes only the prompt and a newline, and restores the terminal mode', async () => {
    const { input, rawModes } = fakeTerminal();
    const output = collector();
    const line = readHiddenLine('Key: ', input, output.stream, NEVER_ABORTED);
    input.write('wsk_secret\r');
    assert.equal(await line, 'wsk_secret');
    assert.equal(output.written(), 'Key: \n');
    assert.deepEqual(rawModes, [true, false]);
  });

  test('Ctrl-C rejects with InterruptedError and restores the terminal mode', async () => {
    const { input, rawModes } = fakeTerminal();
    const line = readHiddenLine('Key: ', input, collector().stream, NEVER_ABORTED);
    input.write('wsk_\u0003');
    await assert.rejects(line, InterruptedError);
    assert.deepEqual(rawModes, [true, false]);
  });

  test('an abort from outside rejects with InterruptedError and restores the terminal mode', async () => {
    const { input, rawModes } = fakeTerminal();
    const interruption = new AbortController();
    const line = readHiddenLine('Key: ', input, collector().stream, interruption.signal);
    interruption.abort();
    await assert.rejects(line, InterruptedError);
    assert.deepEqual(rawModes, [true, false]);
  });

  test('end of input finishes the line', async () => {
    const { input } = fakeTerminal();
    const line = readHiddenLine('Key: ', input, collector().stream, NEVER_ABORTED);
    input.end('partial');
    assert.equal(await line, 'partial');
  });
});

describe('readAllInput', () => {
  test('reads everything and trims it', async () => {
    const input = new PassThrough();
    input.end('  wsk_from_file\n\n');
    assert.equal(await readAllInput(input, NEVER_ABORTED), 'wsk_from_file');
  });

  test('refuses more than the limit', async () => {
    const input = new PassThrough();
    input.end('x'.repeat(20));
    await assert.rejects(readAllInput(input, NEVER_ABORTED, 10), InputTooLongError);
  });

  test('an abort stops the wait for input that never ends', async () => {
    const interruption = new AbortController();
    const input = new PassThrough();
    input.write('wsk_partial');
    const reading = readAllInput(input, interruption.signal);
    interruption.abort();
    await assert.rejects(reading, InterruptedError);
  });
});
