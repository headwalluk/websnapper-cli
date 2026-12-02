import type { Stats } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { normaliseHostUrl, type StoredHost } from '../hosts.js';

export const STORE_VERSION = 1;

export interface HostStore {
  version: typeof STORE_VERSION;
  /** In failover order. */
  hosts: StoredHost[];
}

export type StoreErrorCode = 'config_error' | 'write_error';

/** Thrown when the host store can't be read, is invalid, or can't be written; lists every problem. */
export class StoreError extends Error {
  readonly problems: string[];
  readonly code: StoreErrorCode;

  constructor(problems: string[], code: StoreErrorCode, options?: ErrorOptions) {
    super(problems.join('\n'), options);
    this.name = 'StoreError';
    this.problems = problems;
    this.code = code;
  }
}

const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const GROUP_AND_OTHER_PERMISSIONS = 0o077;
const PERMISSION_BITS = 0o777;
const STORE_FIELDS: readonly string[] = ['version', 'hosts'];
const HOST_FIELDS: readonly string[] = ['url', 'key', 'addedAt'];
const KEY_FORBIDDEN_PATTERN = /[\s\p{Cc}]/u;

/** An empty store, used when the file doesn't exist yet. */
export function emptyStore(): HostStore {
  return { version: STORE_VERSION, hosts: [] };
}

/** True for a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks an API key: non-empty, with no whitespace or control characters. */
export function keyProblem(key: string): string | undefined {
  return key === '' || KEY_FORBIDDEN_PATTERN.test(key) ? 'An API key must not be empty or contain spaces or control characters.' : undefined;
}

/** Validates one host entry, pushing problems; returns the entry when it is usable. */
function parseHost(value: unknown, label: string, problems: string[]): StoredHost | undefined {
  let host: StoredHost | undefined;
  if (!isRecord(value)) {
    problems.push(`${label} must be an object.`);
  } else {
    const startingCount = problems.length;
    for (const field of Object.keys(value).filter((name) => !HOST_FIELDS.includes(name))) {
      problems.push(`${label} has an unknown field "${field}".`);
    }
    const { url, key, addedAt } = value;
    const normalised = typeof url === 'string' ? normaliseHostUrl(url) : undefined;
    if (normalised === undefined || !('url' in normalised) || normalised.url !== url) {
      problems.push(`${label}.url must be a normalised http or https URL; got ${JSON.stringify(url)}.`);
    }
    if (key !== undefined && (typeof key !== 'string' || keyProblem(key) !== undefined)) {
      problems.push(`${label}.key must be a non-empty string without spaces or control characters.`);
    }
    if (typeof addedAt !== 'string' || Number.isNaN(Date.parse(addedAt))) {
      problems.push(`${label}.addedAt must be an ISO 8601 time; got ${JSON.stringify(addedAt)}.`);
    }
    if (problems.length === startingCount) {
      host = { url: url as string, ...(key === undefined ? {} : { key: key as string }), addedAt: addedAt as string };
    }
  }
  return host;
}

/** Parses and validates store JSON. Throws StoreError listing every problem. */
export function parseStore(text: string, source: string): HostStore {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new StoreError([`${source} is not valid JSON: ${(error as Error).message}`], 'config_error', { cause: error });
  }
  if (isRecord(parsed) && typeof parsed.version === 'number' && parsed.version > STORE_VERSION) {
    throw new StoreError([
      `${source} was written by a newer wsnap (format version ${parsed.version}; this one reads ${STORE_VERSION}). Upgrade wsnap.`,
    ], 'config_error');
  }

  const problems: string[] = [];
  const hosts: StoredHost[] = [];
  if (!isRecord(parsed)) {
    problems.push(`${source} must hold a JSON object.`);
  } else {
    for (const field of Object.keys(parsed).filter((name) => !STORE_FIELDS.includes(name))) {
      problems.push(`${source} has an unknown field "${field}".`);
    }
    if (parsed.version !== STORE_VERSION) {
      problems.push(`${source}: version must be ${STORE_VERSION}; got ${JSON.stringify(parsed.version)}.`);
    }
    if (!Array.isArray(parsed.hosts)) {
      problems.push(`${source}: hosts must be a list.`);
    } else {
      for (const [index, value] of parsed.hosts.entries()) {
        const host = parseHost(value, `${source}: hosts[${index}]`, problems);
        if (host !== undefined && hosts.some((existing) => existing.url === host.url)) {
          problems.push(`${source}: hosts[${index}] repeats ${host.url}.`);
        } else if (host !== undefined) {
          hosts.push(host);
        }
      }
    }
  }
  if (problems.length > 0) {
    throw new StoreError(problems, 'config_error');
  }
  return { version: STORE_VERSION, hosts };
}

/** Problems with who owns the store and who can read it; ssh-style, since it holds API keys. */
export function permissionProblems(
  filePath: string,
  fileStats: Pick<Stats, 'uid' | 'mode'>,
  directoryStats: Pick<Stats, 'uid'>,
  currentUid: number | undefined,
): string[] {
  const problems: string[] = [];
  const directoryPath = path.dirname(filePath);
  if (currentUid !== undefined && directoryStats.uid !== currentUid) {
    problems.push(`${directoryPath} belongs to another user (uid ${directoryStats.uid}), not you (uid ${currentUid}). `
      + `If it was created with sudo, run: sudo chown -R ${currentUid} ${directoryPath}`);
  }
  if (currentUid !== undefined && fileStats.uid !== currentUid) {
    problems.push(`${filePath} belongs to another user (uid ${fileStats.uid}), not you (uid ${currentUid}). `
      + `If it was created with sudo, run: sudo chown ${currentUid} ${filePath}`);
  }
  if ((fileStats.mode & GROUP_AND_OTHER_PERMISSIONS) !== 0) {
    const mode = (fileStats.mode & PERMISSION_BITS).toString(8).padStart(4, '0');
    problems.push(`${filePath} is accessible to other users (mode ${mode}) and holds API keys. Run: chmod 600 ${filePath}`);
  }
  return problems;
}

/** True when a filesystem error means the path doesn't exist. */
function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Loads the host store; a missing file is an empty store. Throws StoreError. */
export async function loadStore(filePath: string, currentUid: number | undefined): Promise<HostStore> {
  let store = emptyStore();
  try {
    const fileStats = await stat(filePath);
    const directoryStats = await stat(path.dirname(filePath));
    const problems = permissionProblems(filePath, fileStats, directoryStats, currentUid);
    if (problems.length > 0) {
      throw new StoreError(problems, 'config_error');
    }
    store = parseStore(await readFile(filePath, 'utf8'), filePath);
  } catch (error) {
    if (error instanceof StoreError) {
      throw error;
    }
    if (!isNotFound(error)) {
      throw new StoreError([`Cannot read ${filePath}: ${(error as Error).message}`], 'config_error', { cause: error });
    }
  }
  return store;
}

/** Writes the host store atomically: a 0600 temp file in a 0700 directory, fsync, rename. Throws StoreError. */
export async function saveStore(filePath: string, store: HostStore): Promise<void> {
  const directoryPath = path.dirname(filePath);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  let temporaryCreated = false;
  try {
    await mkdir(directoryPath, { recursive: true, mode: DIRECTORY_MODE });
    const fileHandle = await open(temporaryPath, 'wx', FILE_MODE);
    temporaryCreated = true;
    try {
      await fileHandle.writeFile(`${JSON.stringify(store, null, 2)}\n`);
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }
    await rename(temporaryPath, filePath);
    const directoryHandle = await open(directoryPath, 'r');
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    const problems = [`Cannot write ${filePath}: ${(error as Error).message}`];
    if (temporaryCreated) {
      try {
        await rm(temporaryPath, { force: true });
      } catch (cleanupError) {
        problems.push(`Cannot remove the temporary file ${temporaryPath}: ${(cleanupError as Error).message}`);
      }
    }
    throw new StoreError(problems, 'write_error', { cause: error });
  }
}
