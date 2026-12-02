import { homedir } from 'node:os';
import path from 'node:path';

export const LOG_LEVELS = ['warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Settings {
  /** Absolute path of the host store (config.json). */
  configPath: string;
  connectTimeoutMs: number;
  timeoutMs: number;
  logLevel: LogLevel;
}

/** Settings given as command-line flags, still as text. They override the environment. */
export interface SettingFlags {
  connectTimeoutMs?: string;
  timeoutMs?: string;
}

/** Thrown when settings are invalid; lists every problem found. */
export class SettingsError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid settings:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'SettingsError';
    this.problems = problems;
  }
}

const VARIABLE_PREFIX = 'WSNAP_';
/** Every WSNAP_ variable this tool reads. Any other is reported as a likely typo. */
export const KNOWN_VARIABLES = [
  'WSNAP_CONFIG', 'WSNAP_CONNECT_TIMEOUT_MS', 'WSNAP_TIMEOUT_MS', 'WSNAP_LOG_LEVEL',
] as const;

const CONFIG_DIRECTORY_NAME = 'wsnap';
const CONFIG_FILE_NAME = 'config.json';
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 90_000;
const MINIMUM_TIMEOUT_MS = 100;
const MAXIMUM_CONNECT_TIMEOUT_MS = 60_000;
const MAXIMUM_TIMEOUT_MS = 600_000;
const DEFAULT_LOG_LEVEL: LogLevel = 'warn';

/** Collects problems while reading typed values; each reader returns a fallback so parsing carries on. */
class SettingsReader {
  readonly problems: string[] = [];

  /** Returns a trimmed value, or undefined when unset or empty. */
  static raw(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === '' ? undefined : trimmed;
  }

  /** Reads a whole number in range; source names the variable or flag in problem messages. */
  integer(source: string, value: string | undefined, fallback: number, minimum: number, maximum: number): number {
    const text = SettingsReader.raw(value);
    const parsed = text === undefined ? fallback : Number(text);
    const isValid = Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum;
    if (!isValid) {
      this.problems.push(`${source} must be a whole number from ${minimum} to ${maximum}; got "${value}".`);
    }
    return isValid ? parsed : fallback;
  }

  /** Reads one of a fixed set of values. */
  choice<Choice extends string>(source: string, value: string | undefined, choices: readonly Choice[], fallback: Choice): Choice {
    const text = SettingsReader.raw(value) ?? fallback;
    const matched = choices.find((candidate) => candidate === text);
    if (matched === undefined) {
      this.problems.push(`${source} must be one of ${choices.join(', ')}; got "${text}".`);
    }
    return matched ?? fallback;
  }

  /** Reads an absolute path, or records a problem and returns the fallback. */
  absolutePath(source: string, value: string | undefined, fallback: string): string {
    const text = SettingsReader.raw(value);
    let result = fallback;
    if (text !== undefined && path.isAbsolute(text)) {
      result = text;
    } else if (text !== undefined) {
      this.problems.push(`${source} must be an absolute path; got "${text}".`);
    }
    return result;
  }
}

/** Default host store path: $XDG_CONFIG_HOME/wsnap/config.json, else ~/.config/wsnap/config.json. */
function defaultConfigPath(reader: SettingsReader, variables: Record<string, string | undefined>, homeDirectory: string): string {
  const fallbackBase = path.join(homeDirectory, '.config');
  const base = reader.absolutePath('XDG_CONFIG_HOME', variables.XDG_CONFIG_HOME, fallbackBase);
  return path.join(base, CONFIG_DIRECTORY_NAME, CONFIG_FILE_NAME);
}

/** Validates and normalises settings from a variable map and flags. Throws SettingsError listing every problem. */
export function loadSettings(variables: Record<string, string | undefined>, flags: SettingFlags, homeDirectory: string): Settings {
  const reader = new SettingsReader();
  const knownVariables: readonly string[] = KNOWN_VARIABLES;

  for (const name of Object.keys(variables)) {
    if (name.startsWith(VARIABLE_PREFIX) && !knownVariables.includes(name)) {
      reader.problems.push(`Unknown setting ${name}. Check for a typo.`);
    }
  }

  const fallbackConfigPath = defaultConfigPath(reader, variables, homeDirectory);
  const environmentConnectTimeoutMs = reader.integer('WSNAP_CONNECT_TIMEOUT_MS', variables.WSNAP_CONNECT_TIMEOUT_MS,
    DEFAULT_CONNECT_TIMEOUT_MS, MINIMUM_TIMEOUT_MS, MAXIMUM_CONNECT_TIMEOUT_MS);
  const environmentTimeoutMs = reader.integer('WSNAP_TIMEOUT_MS', variables.WSNAP_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS, MINIMUM_TIMEOUT_MS, MAXIMUM_TIMEOUT_MS);

  const settings: Settings = {
    configPath: reader.absolutePath('WSNAP_CONFIG', variables.WSNAP_CONFIG, fallbackConfigPath),
    connectTimeoutMs: reader.integer('--connect-timeout', flags.connectTimeoutMs,
      environmentConnectTimeoutMs, MINIMUM_TIMEOUT_MS, MAXIMUM_CONNECT_TIMEOUT_MS),
    timeoutMs: reader.integer('--timeout', flags.timeoutMs, environmentTimeoutMs, MINIMUM_TIMEOUT_MS, MAXIMUM_TIMEOUT_MS),
    logLevel: reader.choice('WSNAP_LOG_LEVEL', variables.WSNAP_LOG_LEVEL, LOG_LEVELS, DEFAULT_LOG_LEVEL),
  };

  if (settings.connectTimeoutMs > settings.timeoutMs) {
    reader.problems.push(`The connect timeout (${settings.connectTimeoutMs} ms) must not be longer than the overall timeout (${settings.timeoutMs} ms).`);
  }
  if (reader.problems.length > 0) {
    throw new SettingsError(reader.problems);
  }
  return settings;
}

/** Loads settings from the process environment and the given flags. The only process.env read. */
export function loadSettingsFromEnvironment(flags: SettingFlags): Settings {
  return loadSettings(process.env, flags, homedir());
}
