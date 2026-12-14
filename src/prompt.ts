import { addAbortSignal, type Readable, type Writable } from 'node:stream';

/** stdin, or a stand-in for it in tests. setRawMode exists only on a TTY. */
export type KeyInput = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };

/** Thrown when Ctrl-C stops a command waiting for input or about to save. */
export class InterruptedError extends Error {
  constructor() {
    super('Interrupted.');
    this.name = 'InterruptedError';
  }
}

/** Thrown when stdin holds more than one API key could be. */
export class InputTooLongError extends Error {
  constructor(limitBytes: number) {
    super(`stdin holds more than ${limitBytes} bytes; expected one API key.`);
    this.name = 'InputTooLongError';
  }
}

export interface KeystrokeState {
  text: string;
  done: boolean;
  interrupted: boolean;
}

const ENTER = '\r';
const NEWLINE = '\n';
const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const CTRL_H = '\b';
const DELETE = '\u007f';
const ESCAPE = '\u001b';
const FIRST_PRINTABLE = ' ';
export const STDIN_KEY_LIMIT_BYTES = 4096;

/** Applies one chunk of raw-mode input to the line being typed. */
export function applyKeystrokes(state: KeystrokeState, chunk: string): KeystrokeState {
  const next = { ...state };
  for (const character of chunk) {
    if (next.done || next.interrupted) {
      break;
    }
    if (character === ENTER || character === NEWLINE || character === CTRL_D) {
      next.done = true;
    } else if (character === CTRL_C) {
      next.interrupted = true;
    } else if (character === DELETE || character === CTRL_H) {
      next.text = Array.from(next.text).slice(0, -1).join('');
    } else if (character === ESCAPE) {
      // An arrow or function key arrives as ESC plus printable characters in one chunk: drop the rest.
      break;
    } else if (character >= FIRST_PRINTABLE) {
      next.text += character;
    }
  }
  return next;
}

/** Prompts on output and reads one line from a TTY in raw mode, echoing nothing. Resolves to the trimmed line. */
export function readHiddenLine(promptText: string, input: KeyInput, output: Writable, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let state: KeystrokeState = { text: '', done: false, interrupted: false };

    const finish = (): void => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      signal.removeEventListener('abort', onAbort);
      input.setRawMode?.(false);
      input.pause();
      output.write(NEWLINE);
    };
    const onData = (chunk: string): void => {
      state = applyKeystrokes(state, chunk);
      if (state.interrupted) {
        finish();
        reject(new InterruptedError());
      } else if (state.done) {
        finish();
        resolve(state.text.trim());
      }
    };
    const onEnd = (): void => {
      finish();
      resolve(state.text.trim());
    };

    // Raw mode turns a typed Ctrl-C into a character; this is for a SIGINT sent from elsewhere.
    const onAbort = (): void => {
      finish();
      reject(new InterruptedError());
    };

    output.write(promptText);
    input.setRawMode?.(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.on('end', onEnd);
    input.resume();
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Reads all of input and trims it, refusing more than limitBytes. Aborting signal throws InterruptedError. */
export async function readAllInput(input: Readable, signal: AbortSignal, limitBytes: number = STDIN_KEY_LIMIT_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of addAbortSignal(signal, input)) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buffer.length;
      if (totalBytes > limitBytes) {
        break;
      }
      chunks.push(buffer);
    }
  } catch (error) {
    throw (error as Error).name === 'AbortError' ? new InterruptedError() : error;
  }
  if (totalBytes > limitBytes) {
    throw new InputTooLongError(limitBytes);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}
