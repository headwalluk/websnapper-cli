/** A configured websnapper host, as kept in the host store. */
export interface StoredHost {
  /** Normalised URL: scheme, host, optional port and path prefix, no trailing slash. */
  url: string;
  /** API key; absent for a host in open auth mode. */
  key?: string;
  /** ISO 8601 time the host was first added. */
  addedAt: string;
  /** The user agreed to send the key over plain http:// (host add --allow-insecure-key). */
  allowInsecureKey?: true;
}

export type NormaliseResult = { url: string } | { problem: string };
export type FindResult = { host: StoredHost } | { problem: string };

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const DEFAULT_SCHEME = 'https://';
const ALLOWED_PROTOCOLS: readonly string[] = ['http:', 'https:'];
const TRAILING_SLASHES_PATTERN = /\/+$/;
const KEY_PREFIX_SEPARATOR = '_';
const KEY_PREFIX_MAXIMUM_LENGTH = 8;
const KEY_VISIBLE_SUFFIX_LENGTH = 4;
/** The mask always hides at least this many characters, dropping the suffix and then the prefix to do so. */
const KEY_MINIMUM_HIDDEN_LENGTH = 8;
const KEY_MASK = '…';
const LOOPBACK_HOSTNAMES: readonly string[] = ['localhost', '[::1]'];
const LOOPBACK_IPV4_PATTERN = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/** Normalises a host name or URL: a bare host means https://, an explicit http(s) URL keeps its port and path. */
export function normaliseHostUrl(input: string): NormaliseResult {
  const trimmed = input.trim();
  const candidate = SCHEME_PATTERN.test(trimmed) ? trimmed : `${DEFAULT_SCHEME}${trimmed}`;
  const parsed = URL.canParse(candidate) ? new URL(candidate) : undefined;
  let result: NormaliseResult;

  if (trimmed === '' || parsed === undefined || parsed.hostname === '') {
    result = { problem: `"${input}" is not a host name or URL.` };
  } else if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
    result = { problem: `"${input}" must be a host name, or a URL starting http:// or https://.` };
  } else if (parsed.username !== '' || parsed.password !== '') {
    result = { problem: `"${input}" must not contain a user name or password.` };
  } else if (parsed.search !== '' || parsed.hash !== '') {
    result = { problem: `"${input}" must not contain a query string or fragment.` };
  } else {
    result = { url: `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(TRAILING_SLASHES_PATTERN, '')}` };
  }
  return result;
}

/** Short form for people: the bare host for plain https URLs, otherwise the whole URL. */
export function displayHost(url: string): string {
  const parsed = new URL(url);
  return parsed.protocol === 'https:' && parsed.pathname === '/' ? parsed.host : url;
}

/** Finds a stored host by its URL, or by a bare host name that matches exactly one stored URL. */
export function findHost(hosts: readonly StoredHost[], query: string): FindResult {
  const normalised = normaliseHostUrl(query);
  const exact = 'url' in normalised ? hosts.find((host) => host.url === normalised.url) : undefined;
  const bareName = query.trim().toLowerCase();
  const byName = hosts.filter((host) => {
    const parsed = new URL(host.url);
    return parsed.hostname === bareName || parsed.host === bareName;
  });
  let result: FindResult;

  // A bare name matching several hosts is ambiguous even when one of them is its https:// root.
  if (byName.length > 1) {
    result = { problem: `"${query}" matches ${byName.length} hosts: ${byName.map((host) => host.url).join(', ')}. Give the full URL.` };
  } else if (exact !== undefined) {
    result = { host: exact };
  } else if (byName.length === 1 && byName[0] !== undefined) {
    result = { host: byName[0] };
  } else {
    result = { problem: `No configured host matches "${query}". "wsnap host list" shows them.` };
  }
  return result;
}

/** Masks an API key for display: its prefix, an ellipsis and the last four characters. */
export function maskKey(key: string): string {
  const separatorAt = key.indexOf(KEY_PREFIX_SEPARATOR);
  const fullPrefix = separatorAt >= 0 && separatorAt < KEY_PREFIX_MAXIMUM_LENGTH ? key.slice(0, separatorAt + 1) : '';
  const withSuffix = key.length - fullPrefix.length - KEY_VISIBLE_SUFFIX_LENGTH >= KEY_MINIMUM_HIDDEN_LENGTH;
  const prefix = withSuffix || key.length - fullPrefix.length >= KEY_MINIMUM_HIDDEN_LENGTH ? fullPrefix : '';
  const suffix = withSuffix ? key.slice(-KEY_VISIBLE_SUFFIX_LENGTH) : '';
  return `${prefix}${KEY_MASK}${suffix}`;
}

/** True for localhost, 127.x.x.x and [::1], where plain http:// never leaves the machine. */
export function isLoopbackHost(url: string): boolean {
  const { hostname } = new URL(url);
  return LOOPBACK_HOSTNAMES.includes(hostname) || LOOPBACK_IPV4_PATTERN.test(hostname);
}

/** True when a key for this host would cross the network unencrypted: http:// to anything but loopback. */
export function sendsKeyInClear(url: string): boolean {
  return new URL(url).protocol === 'http:' && !isLoopbackHost(url);
}
