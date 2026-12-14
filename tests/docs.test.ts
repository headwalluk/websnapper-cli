import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { captureCommand } from '../src/commands/capture.js';
import { hostAddCommand, hostListCommand, hostRemoveCommand } from '../src/commands/host.js';
import { sharePreviewCommand } from '../src/commands/share-preview.js';
import { statusCommand, testCommand } from '../src/commands/status.js';
import { viewportsCommand } from '../src/commands/viewports.js';
import { KNOWN_VARIABLES } from '../src/config/env.js';
import { ExitCode } from '../src/exit-codes.js';
import { OUTCOME_KINDS, REFUSED_CODES, TARGET_FAILED_CODES } from '../src/http/classify.js';
import { ClientError } from '../src/results.js';

/** Reads a file from the repository root. */
function readDoc(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

const CLI_DOC = readDoc('docs/cli.md');
const JSON_DOC = readDoc('docs/json-output.md');
const CONFIGURATION_DOC = readDoc('docs/configuration.md');
const COMMANDS = [
  captureCommand, sharePreviewCommand, statusCommand, testCommand, viewportsCommand, hostAddCommand, hostListCommand, hostRemoveCommand,
];

describe('docs are in step with the code', () => {
  test('every exit code is a row of the table in docs/cli.md', () => {
    for (const code of Object.values(ExitCode)) {
      assert.match(CLI_DOC, new RegExp(`^\\| \`${code}\` \\|`, 'm'), `exit code ${code}`);
    }
  });

  test('every command\'s usage appears verbatim in docs/cli.md', () => {
    for (const command of COMMANDS) {
      assert.ok(CLI_DOC.includes(command.usage), command.usage);
    }
  });

  test('every error code is a row in docs/json-output.md', () => {
    for (const code of [...Object.values(ClientError), ...TARGET_FAILED_CODES, ...REFUSED_CODES]) {
      assert.match(JSON_DOC, new RegExp(`^\\| \`${code}\` \\|`, 'm'), `error ${code}`);
    }
  });

  test('every outcome is a row in docs/json-output.md', () => {
    for (const kind of OUTCOME_KINDS.filter((outcome) => outcome !== 'success')) {
      assert.match(JSON_DOC, new RegExp(`^\\| \`${kind}\` \\|`, 'm'), `outcome ${kind}`);
    }
  });

  test('every environment variable is documented in docs/configuration.md and .env.sample', () => {
    const sample = readDoc('.env.sample');
    for (const variable of KNOWN_VARIABLES) {
      assert.match(CONFIGURATION_DOC, new RegExp(`^\\| \`${variable}\` \\|`, 'm'), variable);
      assert.match(sample, new RegExp(`^${variable}=`, 'm'), variable);
    }
  });
});
