import type { IncomingHttpHeaders } from 'node:http';
import { flattenWhitespace } from '../output.js';
import type { NetworkError } from './request.js';

/** What a route promises on 200. */
export type Expected = 'image' | 'json' | 'text';

/** The outcome of one request to one host. */
export type Outcome =
  | { kind: 'success' }
  | { kind: 'unreachable'; detail: string }
  | { kind: 'unhealthy'; detail: string; message?: string }
  | { kind: 'bad_key'; message?: string }
  | { kind: 'rate_limited'; retryAfter?: number; message?: string }
  | { kind: 'busy'; retryAfter?: number; message?: string }
  | { kind: 'target_failed'; error: string; upstreamStatus?: number; message?: string }
  | { kind: 'refused'; error: string; message?: string };

export type OutcomeKind = Outcome['kind'];

export const ERROR_HEADER = 'x-websnapper-error';
const UPSTREAM_STATUS_HEADER = 'x-websnapper-upstream-status';
const RETRY_AFTER_HEADER = 'retry-after';
const STATUS_OK = 200;
export const BODY_INTERRUPTED_DETAIL = 'body_interrupted';
/** Server codes reported as the --json error: the target failed (exit 2) or the request was refused (exit 3). */
export const TARGET_FAILED_CODES: readonly string[] = ['upstream_error', 'upstream_timeout'];
export const REFUSED_CODES: readonly string[] = ['invalid_request', 'url_blocked'];
/** Every outcome kind, checked complete by the type. */
const OUTCOME_KIND_SET: Record<OutcomeKind, true> = {
  success: true, unreachable: true, unhealthy: true, bad_key: true, rate_limited: true, busy: true, target_failed: true, refused: true,
};
export const OUTCOME_KINDS = Object.keys(OUTCOME_KIND_SET) as OutcomeKind[];

const EXPECTED_MEDIA_TYPES: Record<Expected, readonly string[]> = {
  image: ['image/png', 'image/jpeg', 'image/webp'],
  json: ['application/json'],
  text: ['text/plain'],
};

/** Outcomes that send a capture on to the next host. */
const FAILOVER_KINDS: readonly OutcomeKind[] = ['unreachable', 'unhealthy', 'bad_key', 'rate_limited', 'busy'];

/** Reads a single header value, taking the first when repeated. */
function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Parses a whole number of seconds, or undefined. */
function wholeNumber(value: string | undefined): number | undefined {
  const parsed = value === undefined ? Number.NaN : Number(value.trim());
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/** The media type of a Content-Type header, lower-cased, without parameters. */
export function mediaType(headers: IncomingHttpHeaders): string {
  return (headerValue(headers, 'content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Classifies a response by its status and headers alone. */
export function classifyResponse(status: number, headers: IncomingHttpHeaders, expected: Expected): Outcome {
  const errorCode = headerValue(headers, ERROR_HEADER);
  const retryAfter = wholeNumber(headerValue(headers, RETRY_AFTER_HEADER));
  const retry = retryAfter === undefined ? {} : { retryAfter };
  let outcome: Outcome;

  if (status === STATUS_OK && EXPECTED_MEDIA_TYPES[expected].includes(mediaType(headers))) {
    outcome = { kind: 'success' };
  } else if (status === STATUS_OK) {
    outcome = { kind: 'unhealthy', detail: `200 with Content-Type "${mediaType(headers)}"` };
  } else if (errorCode === undefined) {
    // Not from websnapper: a proxy whose backend is down, a captive portal, another server.
    outcome = { kind: 'unhealthy', detail: `HTTP ${status} without ${ERROR_HEADER}` };
  } else if (errorCode === 'unauthorised') {
    outcome = { kind: 'bad_key' };
  } else if (errorCode === 'rate_limited') {
    outcome = { kind: 'rate_limited', ...retry };
  } else if (errorCode === 'unavailable') {
    outcome = { kind: 'busy', ...retry };
  } else if (TARGET_FAILED_CODES.includes(errorCode)) {
    const upstreamStatus = wholeNumber(headerValue(headers, UPSTREAM_STATUS_HEADER));
    outcome = { kind: 'target_failed', error: errorCode, ...(upstreamStatus === undefined ? {} : { upstreamStatus }) };
  } else if (REFUSED_CODES.includes(errorCode)) {
    outcome = { kind: 'refused', error: errorCode };
  } else if (errorCode === 'not_found' || errorCode === 'method_not_allowed') {
    outcome = { kind: 'unhealthy', detail: `${errorCode}: check the host's URL and path prefix` };
  } else {
    outcome = { kind: 'unhealthy', detail: `HTTP ${status} ${errorCode}` };
  }
  return outcome;
}

/** Classifies a request that failed before or during the response. */
export function classifyNetworkError(error: NetworkError, duringBody: boolean): Outcome {
  return { kind: 'unreachable', detail: duringBody ? `${BODY_INTERRUPTED_DETAIL}: ${error.detail}` : error.detail };
}

/** True when the outcome is a host problem, so a capture tries the next host. */
export function isFailover(outcome: Outcome): boolean {
  return FAILOVER_KINDS.includes(outcome.kind);
}

/** The text of the first <p> in a websnapper error page, unescaped. */
export function errorPageMessage(html: string): string | undefined {
  const match = /<p>([\s\S]*?)<\/p>/i.exec(html);
  const text = match?.[1]
    ?.replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&amp;/g, '&');
  return text === undefined ? undefined : flattenWhitespace(text);
}

/** The message of a websnapper JSON error; undefined when the JSON is malformed or has none. */
export function errorJsonMessage(json: string): string | undefined {
  let message: unknown;
  try {
    message = (JSON.parse(json) as { message?: unknown } | null)?.message;
  } catch (error) {
    // The status and header already decided the outcome; only the explanation is lost.
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
  }
  return typeof message === 'string' && message.trim() !== '' ? flattenWhitespace(message) : undefined;
}

/** A short human description: "online", "busy (retry after 5 s)", "unreachable (ECONNREFUSED)". */
export function describeOutcome(outcome: Outcome): string {
  const retry = 'retryAfter' in outcome && outcome.retryAfter !== undefined ? ` (retry after ${outcome.retryAfter} s)` : '';
  const descriptions: Record<OutcomeKind, string> = {
    success: 'online',
    unreachable: `unreachable (${'detail' in outcome ? outcome.detail : ''})`,
    unhealthy: `unhealthy (${'detail' in outcome ? outcome.detail : ''})`,
    bad_key: 'bad key',
    rate_limited: `rate limited${retry}`,
    busy: `busy${retry}`,
    target_failed: 'target failed',
    refused: 'refused',
  };
  return descriptions[outcome.kind];
}

/** The optional fields of an outcome, for --json output. */
export function outcomeFields(outcome: Outcome): Record<string, string | number> {
  const fields: Record<string, string | number | undefined> = {
    detail: 'detail' in outcome ? outcome.detail : undefined,
    retryAfter: 'retryAfter' in outcome ? outcome.retryAfter : undefined,
    upstreamStatus: 'upstreamStatus' in outcome ? outcome.upstreamStatus : undefined,
    message: 'message' in outcome ? outcome.message : undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string | number] => entry[1] !== undefined));
}
