import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';

export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface RecordedRequest {
  path: string;
  authorization: string | undefined;
  userAgent: string | undefined;
}

export interface FakeWebsnapper {
  /** Base URL, e.g. http://127.0.0.1:41234 */
  url: string;
  requests: RecordedRequest[];
  /** Replaces how the server answers. */
  handle(handler: Handler): void;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';

/** Escapes text for the error page, as websnapper does. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Sends a websnapper-style error page with X-Websnapper-Error. */
export function sendWebsnapperError(response: ServerResponse, status: number, code: string, message: string, extraHeaders: Record<string, string> = {}): void {
  const title = `${status} ${http.STATUS_CODES[status] ?? ''}`;
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Websnapper-Error': code, ...extraHeaders });
  response.end(`<!doctype html>\n<title>${title}</title>\n<h1>${title}</h1>\n<p>${escapeHtml(message)}</p>\n`);
}

/** Sends a page without the websnapper header, as a reverse proxy does when its backend is down. */
export function sendProxyError(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'Content-Type': 'text/html' });
  response.end(`<html><body><h1>${status} Proxy Error</h1></body></html>`);
}

/** Sends JSON with status 200. */
export function sendJson(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

export const VIEWPORTS_BODY = {
  viewports: [
    { slug: 'desktop', label: 'Desktop', width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false },
    { slug: 'iphone-11', label: 'iPhone 11', width: 414, height: 828, deviceScaleFactor: 2, isMobile: true },
  ],
};

/** Starts a local HTTP server standing in for websnapper, answering 404 until given a handler. */
export async function startFakeWebsnapper(): Promise<FakeWebsnapper> {
  let current: Handler = (unusedRequest, response) => sendWebsnapperError(response, 404, 'not_found', 'No such route.');
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    requests.push({ path: request.url ?? '', authorization: request.headers.authorization, userAgent: request.headers['user-agent'] });
    current(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${HOST}:${port}`,
    requests,
    handle: (handler) => {
      current = handler;
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** A URL on a port with nothing listening: connections are refused. */
export async function closedPortUrl(): Promise<string> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://${HOST}:${port}`;
}

/** A TCP server that accepts connections and never answers. */
export async function startSilentServer(): Promise<{ url: string; close(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${HOST}:${port}`,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close(() => resolve());
    }),
  };
}
