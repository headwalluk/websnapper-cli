import type { IncomingHttpHeaders } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { StoredHost } from '../hosts.js';
import { flattenWhitespace, formatBytes } from '../output.js';
import { ClientError } from '../results.js';
import {
  classifyNetworkError, classifyResponse, ERROR_HEADER, errorJsonMessage, errorPageMessage, mediaType, type Expected, type Outcome,
} from './classify.js';
import { NetworkError, readBodyText, request, type HttpResponse } from './request.js';
import { isShareReport, type ShareReport } from './share-report.js';

/** How to reach hosts: timeouts, the User-Agent, and (tests only) a DNS stand-in. */
export interface ClientOptions {
  connectTimeoutMs: number;
  timeoutMs: number;
  userAgent: string;
  lookup?: LookupFunction;
  /** Aborts requests in flight: Ctrl-C, or test settling on another host. */
  signal?: AbortSignal;
}

export interface Viewport {
  slug: string;
  label: string;
  width: number;
  height: number;
  [field: string]: unknown;
}

export interface RouteResult {
  outcome: Outcome;
  /** The body as text, for a successful JSON or text route. */
  body?: string;
  /** Set when the body was longer than the route's limit, and cut there. */
  truncated?: boolean;
}

export const ROUTES = { health: '/health', viewports: '/v1/viewports', snapshot: '/v1/snapshot', sharePreview: '/v1/share-preview' } as const;
/** The websnapper version that added a route, for routes not every server has. */
const ROUTE_ADDED_IN: Partial<Record<string, string>> = { [ROUTES.sharePreview]: '1.1.0' };
const NOT_FOUND_CODE = 'not_found';
const JSON_MEDIA_TYPE = 'application/json';
const ERROR_BODY_LIMIT_BYTES = 64 * 1024;
const SMALL_BODY_LIMIT_BYTES = 1024 * 1024;
/** A report repeats the page's text under its tags and each platform, so it can be several times the page's size. */
const SHARE_REPORT_LIMIT_BYTES = 16_000_000;
const HEALTH_OK_BODY = 'ok';
const FINAL_URL_HEADER = 'x-websnapper-final-url';
const UPSTREAM_STATUS_HEADER = 'x-websnapper-upstream-status';
const RENDER_MS_HEADER = 'x-websnapper-render-ms';

/** The full URL of a route on a host, keeping the host's path prefix. */
export function routeUrl(host: StoredHost, route: string, query?: URLSearchParams): URL {
  const url = new URL(`${host.url}${route}`);
  if (query !== undefined) {
    url.search = query.toString();
  }
  return url;
}

/** Request headers for a host: the bearer key when it has one and the route needs it. */
export function requestHeaders(host: StoredHost, options: ClientOptions, sendKey = true): Record<string, string> {
  return {
    'User-Agent': options.userAgent,
    ...(host.key === undefined || !sendKey ? {} : { Authorization: `Bearer ${host.key}` }),
  };
}

/** Reads an error body for its message; one cut off in transit just has none. */
async function readErrorBody(response: HttpResponse): Promise<string> {
  let text = '';
  try {
    ({ text } = await readBodyText(response.body, ERROR_BODY_LIMIT_BYTES));
  } catch (error) {
    // The status and header already decided the outcome; only the explanation is lost.
    if (!(error instanceof NetworkError)) {
      throw error;
    }
  }
  return text;
}

/** Adds the message of an HTML or JSON error body to an outcome, only when websnapper itself sent it. */
function withMessage(outcome: Outcome, headers: IncomingHttpHeaders, body: string): Outcome {
  const parseMessage = mediaType(headers) === JSON_MEDIA_TYPE ? errorJsonMessage : errorPageMessage;
  const message = headers[ERROR_HEADER] === undefined ? undefined : parseMessage(body);
  return message === undefined || outcome.kind === 'success' || outcome.kind === 'unreachable' ? outcome : { ...outcome, message };
}

/** Adds, to a 404 for a route that not every server has, that the server may be too old. */
function withVersionHint(outcome: Outcome, headers: IncomingHttpHeaders, route: string): Outcome {
  const addedIn = ROUTE_ADDED_IN[route];
  return outcome.kind === 'unhealthy' && headers[ERROR_HEADER] === NOT_FOUND_CODE && addedIn !== undefined
    ? { ...outcome, detail: `${outcome.detail}, or the server is older than websnapper ${addedIn}` }
    : outcome;
}

/** A classified response; on success the body is left unread for the caller. */
export interface OpenedRoute {
  outcome: Outcome;
  response?: HttpResponse;
}

/** GETs a route and classifies it, reading the error page of a failure. Never throws for network failures. */
async function openRoute(host: StoredHost, route: string, expected: Expected, options: ClientOptions, query?: URLSearchParams): Promise<OpenedRoute> {
  let headersReceived = false;
  let result: OpenedRoute;
  try {
    const response = await request({
      url: routeUrl(host, route, query),
      headers: requestHeaders(host, options, route !== ROUTES.health),
      connectTimeoutMs: options.connectTimeoutMs,
      timeoutMs: options.timeoutMs,
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    headersReceived = true;
    const outcome = withVersionHint(classifyResponse(response.status, response.headers, expected), response.headers, route);
    result = outcome.kind === 'success'
      ? { outcome, response }
      : { outcome: withMessage(outcome, response.headers, await readErrorBody(response)) };
  } catch (error) {
    if (!(error instanceof NetworkError)) {
      throw error;
    }
    result = { outcome: classifyNetworkError(error, headersReceived) };
  }
  return result;
}

/** GETs a route on a host, classifies it and reads its body up to a limit. Never throws for network failures. */
export async function getRoute(
  host: StoredHost, route: string, expected: Expected, options: ClientOptions, query?: URLSearchParams, limitBytes = SMALL_BODY_LIMIT_BYTES,
): Promise<RouteResult> {
  const opened = await openRoute(host, route, expected, options, query);
  let result: RouteResult = { outcome: opened.outcome };
  if (opened.response !== undefined) {
    try {
      const { text, truncated } = await readBodyText(opened.response.body, limitBytes);
      result = { outcome: opened.outcome, body: text, truncated };
    } catch (error) {
      if (!(error instanceof NetworkError)) {
        throw error;
      }
      result = { outcome: classifyNetworkError(error, true) };
    }
  }
  return result;
}

/** Requests a screenshot. On success the image body is left unread, to be streamed by the caller. */
export function openSnapshot(host: StoredHost, query: URLSearchParams, options: ClientOptions): Promise<OpenedRoute> {
  return openRoute(host, ROUTES.snapshot, 'image', options, query);
}

/** What a successful snapshot response says about the capture. */
export interface SnapshotMetadata {
  contentType: string;
  finalUrl?: string;
  upstreamStatus?: number;
  renderMs?: number;
}

/** Reads the X-Websnapper-* success headers and the image type. */
export function snapshotMetadata(headers: IncomingHttpHeaders): SnapshotMetadata {
  const text = (name: string): string | undefined => {
    const value = headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const integer = (name: string): number | undefined => {
    const value = Number(text(name));
    return text(name) !== undefined && Number.isInteger(value) ? value : undefined;
  };
  const finalUrl = text(FINAL_URL_HEADER);
  const upstreamStatus = integer(UPSTREAM_STATUS_HEADER);
  const renderMs = integer(RENDER_MS_HEADER);
  return {
    contentType: mediaType(headers),
    ...(finalUrl === undefined ? {} : { finalUrl }),
    ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
    ...(renderMs === undefined ? {} : { renderMs }),
  };
}

/** Checks /health: success only for 200 "ok". */
export async function checkHealth(host: StoredHost, options: ClientOptions): Promise<Outcome> {
  const { outcome, body } = await getRoute(host, ROUTES.health, 'text', options);
  return outcome.kind === 'success' && body?.trim() !== HEALTH_OK_BODY
    ? { kind: 'unhealthy', detail: `/health answered 200 "${body?.replace(/\s+/g, ' ').trim().slice(0, 40)}"` }
    : outcome;
}

/** True for a parsed /v1/viewports body. */
function isViewportList(value: unknown): value is { viewports: Viewport[] } {
  const viewports = (value as { viewports?: unknown } | null)?.viewports;
  return Array.isArray(viewports) && viewports.every((viewport: unknown) => {
    const entry = viewport as Partial<Viewport> | null;
    return typeof entry?.slug === 'string' && typeof entry.label === 'string' && typeof entry.width === 'number' && typeof entry.height === 'number';
  });
}

export interface ViewportsResult {
  outcome: Outcome;
  viewports?: Viewport[];
}

/** Parses a JSON route's body; one that isn't what the route promises makes the host unhealthy. */
function parseJsonBody<Body>(route: string, body: string, isExpected: (value: unknown) => value is Body, expectation: string): { outcome: Outcome; parsed?: Body } {
  let result: { outcome: Outcome; parsed?: Body };
  try {
    const parsed: unknown = JSON.parse(body);
    result = isExpected(parsed)
      ? { outcome: { kind: 'success' }, parsed }
      : { outcome: { kind: 'unhealthy', detail: `${route} sent JSON without ${expectation}` } };
  } catch (error) {
    result = { outcome: { kind: 'unhealthy', detail: `${route} sent invalid JSON: ${flattenWhitespace((error as Error).message)}` } };
  }
  return result;
}

/** Fetches /v1/viewports, which also proves the key works. */
export async function fetchViewports(host: StoredHost, options: ClientOptions): Promise<ViewportsResult> {
  const { outcome, body } = await getRoute(host, ROUTES.viewports, 'json', options);
  let result: ViewportsResult = { outcome };
  if (outcome.kind === 'success') {
    const { outcome: parsedOutcome, parsed } = parseJsonBody(ROUTES.viewports, body ?? '', isViewportList, 'a viewports list');
    result = { outcome: parsedOutcome, ...(parsed === undefined ? {} : { viewports: parsed.viewports }) };
  }
  return result;
}

export interface ShareReportResult {
  outcome: Outcome;
  report?: ShareReport;
}

/** Fetches a page's share report. One over the size limit is the page's fault, so it counts as a failed target. */
export async function fetchShareReport(host: StoredHost, query: URLSearchParams, options: ClientOptions): Promise<ShareReportResult> {
  const { outcome, body, truncated } = await getRoute(host, ROUTES.sharePreview, 'json', options, query, SHARE_REPORT_LIMIT_BYTES);
  let result: ShareReportResult = { outcome };
  if (truncated === true) {
    const message = `The page's share report is over ${formatBytes(SHARE_REPORT_LIMIT_BYTES)}, too large to read.`;
    result = { outcome: { kind: 'target_failed', error: ClientError.reportTooLarge, message } };
  } else if (outcome.kind === 'success') {
    const { outcome: parsedOutcome, parsed } = parseJsonBody(ROUTES.sharePreview, body ?? '', isShareReport, 'a share report');
    result = { outcome: parsedOutcome, ...(parsed === undefined ? {} : { report: parsed }) };
  }
  return result;
}

/** Overall timeout for checks (status, test, host add): short, since nothing renders. */
export const CHECK_TIMEOUT_MS = 10_000;

/** Client options for a check: the configured timeouts, capped at CHECK_TIMEOUT_MS overall. */
export function checkOptions(options: ClientOptions): ClientOptions {
  return { ...options, timeoutMs: Math.min(options.timeoutMs, CHECK_TIMEOUT_MS) };
}
