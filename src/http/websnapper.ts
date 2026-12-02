import type { IncomingHttpHeaders } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { StoredHost } from '../hosts.js';
import { classifyNetworkError, classifyResponse, ERROR_HEADER, errorPageMessage, mediaType, type Expected, type Outcome } from './classify.js';
import { NetworkError, readBodyText, request, type HttpResponse } from './request.js';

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
}

export const ROUTES = { health: '/health', viewports: '/v1/viewports', snapshot: '/v1/snapshot' } as const;
const ERROR_BODY_LIMIT_BYTES = 64 * 1024;
const SMALL_BODY_LIMIT_BYTES = 1024 * 1024;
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

/** Reads an error page for its message; a page cut off in transit just has none. */
async function readErrorPage(response: HttpResponse): Promise<string> {
  let html = '';
  try {
    html = await readBodyText(response.body, ERROR_BODY_LIMIT_BYTES);
  } catch (error) {
    // The status and header already decided the outcome; only the explanation is lost.
    if (!(error instanceof NetworkError)) {
      throw error;
    }
  }
  return html;
}

/** Adds the error page's message to an outcome, only when websnapper itself sent the page. */
function withMessage(outcome: Outcome, headers: IncomingHttpHeaders, html: string): Outcome {
  const message = headers[ERROR_HEADER] === undefined ? undefined : errorPageMessage(html);
  return message === undefined || outcome.kind === 'success' || outcome.kind === 'unreachable' ? outcome : { ...outcome, message };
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
    const outcome = classifyResponse(response.status, response.headers, expected);
    result = outcome.kind === 'success'
      ? { outcome, response }
      : { outcome: withMessage(outcome, response.headers, await readErrorPage(response)) };
  } catch (error) {
    if (!(error instanceof NetworkError)) {
      throw error;
    }
    result = { outcome: classifyNetworkError(error, headersReceived) };
  }
  return result;
}

/** GETs a small route on a host, classifies it and reads its body. Never throws for network failures. */
export async function getRoute(host: StoredHost, route: string, expected: Expected, options: ClientOptions): Promise<RouteResult> {
  const opened = await openRoute(host, route, expected, options);
  let result: RouteResult = { outcome: opened.outcome };
  if (opened.response !== undefined) {
    try {
      result = { outcome: opened.outcome, body: await readBodyText(opened.response.body, SMALL_BODY_LIMIT_BYTES) };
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

/** Parses a /v1/viewports body; a body that isn't a viewport list makes the host unhealthy. */
function parseViewports(body: string): ViewportsResult {
  let result: ViewportsResult;
  try {
    const parsed: unknown = JSON.parse(body);
    result = isViewportList(parsed)
      ? { outcome: { kind: 'success' }, viewports: parsed.viewports }
      : { outcome: { kind: 'unhealthy', detail: '/v1/viewports sent JSON without a viewports list' } };
  } catch (error) {
    result = { outcome: { kind: 'unhealthy', detail: `/v1/viewports sent invalid JSON: ${(error as Error).message}` } };
  }
  return result;
}

/** Fetches /v1/viewports, which also proves the key works. */
export async function fetchViewports(host: StoredHost, options: ClientOptions): Promise<ViewportsResult> {
  const { outcome, body } = await getRoute(host, ROUTES.viewports, 'json', options);
  return outcome.kind === 'success' ? parseViewports(body ?? '') : { outcome };
}

/** Overall timeout for checks (status, test, host add): short, since nothing renders. */
export const CHECK_TIMEOUT_MS = 10_000;

/** Client options for a check: the configured timeouts, capped at CHECK_TIMEOUT_MS overall. */
export function checkOptions(options: ClientOptions): ClientOptions {
  return { ...options, timeoutMs: Math.min(options.timeoutMs, CHECK_TIMEOUT_MS) };
}
