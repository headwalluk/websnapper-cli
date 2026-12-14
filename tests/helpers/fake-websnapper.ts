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

/** Sends an error the way /v1/share-preview does: the same status and headers, with a JSON body. */
export function sendWebsnapperJsonError(response: ServerResponse, status: number, code: string, message: string, extraHeaders: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'X-Websnapper-Error': code, ...extraHeaders });
  response.end(JSON.stringify({ error: code, message }));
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

/** A few bytes standing in for a PNG. */
export const IMAGE_BYTES = Buffer.from('\x89PNG\r\n\x1a\n fake image body for tests', 'latin1');

/** Sends a successful snapshot: the image with websnapper's success headers. */
export function sendImage(response: ServerResponse, body: Buffer = IMAGE_BYTES, contentType = 'image/png'): void {
  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'X-Websnapper-Final-Url': 'https://example.com/',
    'X-Websnapper-Upstream-Status': '200',
    'X-Websnapper-Render-Ms': '812',
  });
  response.end(body);
}

/** Sends the headers and the first part of an image, then drops the connection. */
export function sendCutOffImage(response: ServerResponse, body: Buffer = IMAGE_BYTES): void {
  response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(body.length) });
  response.write(body.subarray(0, Math.floor(body.length / 2)), () => {
    response.socket?.destroy();
  });
}

export const VIEWPORTS_BODY = {
  viewports: [
    { slug: 'desktop', label: 'Desktop', width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false },
    { slug: 'iphone-11', label: 'iPhone 11', width: 414, height: 828, deviceScaleFactor: 2, isMobile: true },
  ],
};

/** A platform entry of a share report, showing the plain large card. */
function sharePlatform(label: string, changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label, title: 'Example', title_from: 'og:title', description: 'An example.', description_from: 'og:description',
    image_url: 'https://example.com/card.png', image_from: 'og:image', card: 'large', reason: null,
    crop: { ratio: 1.91, axis: 'height', percent: 0 }, notes: [], verified_on: '2026-12-13', verified_by: 'real shares', ...changes,
  };
}

/** A /v1/share-preview body: large cards everywhere, one WhatsApp warning, one X error and one twitter-group warning. */
export const SHARE_REPORT = {
  url: 'https://example.com/post', final_url: 'https://example.com/post/', fetched_as: 'websnapper', user_agent: 'websnapper/1.1.0',
  redirects: [{ url: 'https://example.com/post', status: 301 }], status: 200, timing_ms: 150, content_type: 'text/html; charset=UTF-8',
  tags: { 'og:title': ['Example'] }, fallbacks: { title: 'Example', description: null, canonical: null },
  image: {
    url: 'https://example.com/card.png', from: 'og:image', status: 200, content_type: 'image/png', format: 'png',
    width: 1200, height: 630, animated: false, bytes: 13430, error: null,
  },
  checks: [
    { id: 'page-https', group: 'fetch', level: 'pass', message: 'Served over HTTPS.' },
    { id: 'og-type', group: 'core', level: 'warning', message: 'No og:type.' },
    { id: 'description-length', group: 'core', level: 'warning', message: 'WhatsApp suggests at most 80 characters; this has 132.', platforms: ['whatsapp'] },
    { id: 'description-length', group: 'core', level: 'pass', message: 'The description fits.', platforms: ['facebook', 'x'] },
    { id: 'og-image-alt', group: 'core', level: 'info', message: 'No og:image:alt.' },
    { id: 'twitter-card', group: 'twitter', level: 'warning', message: 'twitter:card is not a card type X knows.', value: 'big' },
    { id: 'image-file-size', group: 'image', level: 'error', message: 'Over the 5 MB limit of X.', platforms: ['x'] },
  ],
  platforms: {
    facebook: sharePlatform('Facebook', { crop: { ratio: 1.91, axis: 'height', percent: 6.9 } }),
    whatsapp: sharePlatform('WhatsApp'),
    x: sharePlatform('X', { card: 'none', reason: 'The image is too heavy.', crop: null, verified_by: 'documentation' }),
  },
  summary: { errors: 1, warnings: 3, infos: 1, passes: 2 },
  egress: 'Fetched from the websnapper host.',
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
