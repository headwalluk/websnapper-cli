import http, { type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';

export interface RequestOptions {
  url: URL;
  headers: Record<string, string>;
  /** From the start of the request (DNS included) to the TCP connection. */
  connectTimeoutMs: number;
  /** From the start of the request to the end of the body. */
  timeoutMs: number;
  /** Replaces DNS lookup; tests use it to stall or fail the connect phase. */
  lookup?: LookupFunction;
  /** Aborting it destroys the request or response with detail "interrupted". */
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** Must be read to the end or destroyed: the overall timer runs until it closes. */
  body: IncomingMessage;
}

/** A request that failed at the network level. detail is an errno code (ECONNREFUSED), connect_timeout or timeout. */
export class NetworkError extends Error {
  readonly detail: string;

  constructor(detail: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NetworkError';
    this.detail = detail;
  }
}

export const CONNECT_TIMEOUT_DETAIL = 'connect_timeout';
export const TIMEOUT_DETAIL = 'timeout';
export const INTERRUPTED_DETAIL = 'interrupted';
const FALLBACK_DETAIL = 'network_error';

/** Wraps any error from the socket or stream as a NetworkError, keeping one that already is. */
export function toNetworkError(error: unknown): NetworkError {
  const code = (error as NodeJS.ErrnoException).code;
  return error instanceof NetworkError
    ? error
    : new NetworkError(code ?? FALLBACK_DETAIL, (error as Error).message, { cause: error });
}

/** GETs a URL with a connect timeout and an overall timeout. Resolves at the headers; rejects with NetworkError. */
export function request(options: RequestOptions): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const transport = options.url.protocol === 'https:' ? https : http;
    let response: IncomingMessage | undefined;

    const outgoing = transport.request(options.url, {
      method: 'GET',
      headers: options.headers,
      agent: false,
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    }, (incoming) => {
      clearTimeout(connectTimer);
      response = incoming;
      incoming.once('close', finish);
      resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, body: incoming });
    });

    const connectTimer = setTimeout(() => {
      outgoing.destroy(new NetworkError(CONNECT_TIMEOUT_DETAIL, `No connection within ${options.connectTimeoutMs} ms.`));
    }, options.connectTimeoutMs);
    const overallTimer = setTimeout(() => {
      const error = new NetworkError(TIMEOUT_DETAIL, `No complete response within ${options.timeoutMs} ms.`);
      // After the headers, destroying the response is what makes its body stream fail with this error.
      (response ?? outgoing).destroy(error);
    }, options.timeoutMs);
    const onAbort = (): void => {
      (response ?? outgoing).destroy(new NetworkError(INTERRUPTED_DETAIL, 'Interrupted.'));
    };
    /** Stops the overall timer and the abort listener once the exchange is over. */
    function finish(): void {
      clearTimeout(overallTimer);
      options.signal?.removeEventListener('abort', onAbort);
    }

    outgoing.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', () => clearTimeout(connectTimer));
      } else {
        clearTimeout(connectTimer);
      }
    });
    outgoing.on('error', (error) => {
      clearTimeout(connectTimer);
      if (response === undefined) {
        finish();
      }
      // Once resolved, the same error reaches the caller through the body stream instead.
      reject(toNetworkError(error));
    });
    if (options.signal?.aborted === true) {
      onAbort();
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true });
    }
    outgoing.end();
  });
}

/** A body as text, and whether it was cut at the limit. */
export interface BodyText {
  text: string;
  truncated: boolean;
}

/** Reads a body as UTF-8 text, keeping at most limitBytes and destroying the rest. Rejects with NetworkError. */
export async function readBodyText(body: IncomingMessage, limitBytes: number): Promise<BodyText> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of body) {
      const buffer = chunk as Buffer;
      chunks.push(buffer.subarray(0, Math.max(0, limitBytes - totalBytes)));
      totalBytes += buffer.length;
      if (totalBytes > limitBytes) {
        break;
      }
    }
  } catch (error) {
    throw toNetworkError(error);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated: totalBytes > limitBytes };
}
