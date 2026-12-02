import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseEnv } from 'node:util';
import { KNOWN_VARIABLES, loadSettings, SettingsError } from '../../src/config/env.js';

const HOME_DIRECTORY = '/home/example';

/** Runs loadSettings and returns its problems, failing the test if it doesn't throw. */
function problemsFor(variables: Record<string, string>, flags: Record<string, string> = {}): string[] {
  let problems: string[] = [];
  assert.throws(() => loadSettings(variables, flags, HOME_DIRECTORY), (error: unknown) => {
    assert.ok(error instanceof SettingsError);
    problems = error.problems;
    return true;
  });
  return problems;
}

describe('loadSettings', () => {
  test('an empty environment gives the documented defaults', () => {
    const settings = loadSettings({}, {}, HOME_DIRECTORY);
    assert.deepEqual(settings, {
      configPath: '/home/example/.config/wsnap/config.json',
      connectTimeoutMs: 5000,
      timeoutMs: 90000,
      logLevel: 'warn',
    });
  });

  test('XDG_CONFIG_HOME moves the default config path', () => {
    const settings = loadSettings({ XDG_CONFIG_HOME: '/srv/config' }, {}, HOME_DIRECTORY);
    assert.equal(settings.configPath, '/srv/config/wsnap/config.json');
  });

  test('WSNAP_CONFIG overrides the config path', () => {
    const settings = loadSettings({ WSNAP_CONFIG: '/tmp/wsnap.json', XDG_CONFIG_HOME: '/srv/config' }, {}, HOME_DIRECTORY);
    assert.equal(settings.configPath, '/tmp/wsnap.json');
  });

  test('flags override the environment', () => {
    const settings = loadSettings({ WSNAP_CONNECT_TIMEOUT_MS: '2000', WSNAP_TIMEOUT_MS: '30000' },
      { connectTimeoutMs: '1000', timeoutMs: '20000' }, HOME_DIRECTORY);
    assert.equal(settings.connectTimeoutMs, 1000);
    assert.equal(settings.timeoutMs, 20000);
  });

  test('every problem is reported at once', () => {
    const problems = problemsFor({
      WSNAP_CONFIG: 'relative/config.json',
      WSNAP_CONNECT_TIMEOUT_MS: 'soon',
      WSNAP_TIMEOUT_MS: '0',
      WSNAP_LOG_LEVEL: 'loud',
      WSNAP_TIMEOUTMS: '100',
    }, { timeoutMs: '1.5' });
    assert.deepEqual(problems, [
      'Unknown setting WSNAP_TIMEOUTMS. Check for a typo.',
      'WSNAP_CONNECT_TIMEOUT_MS must be a whole number from 100 to 60000; got "soon".',
      'WSNAP_TIMEOUT_MS must be a whole number from 100 to 600000; got "0".',
      'WSNAP_CONFIG must be an absolute path; got "relative/config.json".',
      '--timeout must be a whole number from 100 to 600000; got "1.5".',
      'WSNAP_LOG_LEVEL must be one of warn, info, debug; got "loud".',
    ]);
  });

  test('a relative XDG_CONFIG_HOME is a problem', () => {
    assert.deepEqual(problemsFor({ XDG_CONFIG_HOME: 'config' }), ['XDG_CONFIG_HOME must be an absolute path; got "config".']);
  });

  test('a connect timeout longer than the overall timeout is a problem', () => {
    assert.deepEqual(problemsFor({}, { connectTimeoutMs: '10000', timeoutMs: '5000' }), [
      'The connect timeout (10000 ms) must not be longer than the overall timeout (5000 ms).',
    ]);
  });

  test('variables without the WSNAP_ prefix are ignored', () => {
    assert.doesNotThrow(() => loadSettings({ PATH: '/usr/bin', WSNAPPER: 'x' }, {}, HOME_DIRECTORY));
  });
});

describe('.env.sample', () => {
  const sampleVariables = Object.keys(parseEnv(readFileSync(new URL('../../.env.sample', import.meta.url), 'utf8')));

  test('documents every setting the reader accepts, and nothing else', () => {
    assert.deepEqual([...sampleVariables].sort(), [...KNOWN_VARIABLES].sort());
  });

  test('its values load without problems', () => {
    const sample = parseEnv(readFileSync(new URL('../../.env.sample', import.meta.url), 'utf8'));
    assert.doesNotThrow(() => loadSettings(sample, {}, HOME_DIRECTORY));
  });
});
