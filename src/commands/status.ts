import type { Command, CommandContext, CommandResult } from '../command.js';
import { ExitCode } from '../exit-codes.js';
import { attemptData, selectHosts, type Attempt } from '../failover.js';
import { displayHost, type StoredHost } from '../hosts.js';
import { describeOutcome, outcomeFields, type Outcome } from '../http/classify.js';
import { checkHealth, checkOptions, fetchViewports, type ClientOptions } from '../http/websnapper.js';
import { columns, hostCountHeading } from '../output.js';
import { ClientError, usageError } from '../results.js';

const ONLINE_STATE = 'online';
const NO_HOST_MESSAGE = 'No working host';

/** Checks one host: /health for readiness, then /v1/viewports for the key. */
async function checkHost(host: StoredHost, options: ClientOptions): Promise<Outcome> {
  const health = await checkHealth(host, options);
  return health.kind === 'success' ? (await fetchViewports(host, options)).outcome : health;
}

/** The problem when a command that takes no arguments is given some. */
function noOperandsProblem(context: CommandContext, name: string): string | undefined {
  return context.operands.length === 0 ? undefined : `${name} takes no arguments; got: ${context.operands.join(' ')}.`;
}

/** Checks every selected host at once and reports each one's state. */
async function runStatus(context: CommandContext): Promise<CommandResult> {
  const problem = noOperandsProblem(context, 'status');
  if (problem !== undefined) {
    return usageError([problem]);
  }
  const selection = await selectHosts(context);
  if ('result' in selection) {
    return selection.result;
  }

  const options = checkOptions(context.client);
  const checked = await Promise.all(selection.hosts.map(async (host): Promise<Attempt> => ({ host, outcome: await checkHost(host, options) })));
  const anyOnline = checked.some((attempt) => attempt.outcome.kind === 'success');
  const lines = columns(checked.map((attempt) => [displayHost(attempt.host.url), describeOutcome(attempt.outcome)]));
  const heading = context.args.strings.host === undefined ? [hostCountHeading(checked.length)] : [];
  return {
    exitCode: anyOnline ? ExitCode.success : ExitCode.noHost,
    data: {
      ...(anyOnline ? {} : { error: ClientError.noHost, message: `${NO_HOST_MESSAGE}.` }),
      hosts: checked.map((attempt) => ({
        host: attempt.host.url,
        state: attempt.outcome.kind === 'success' ? ONLINE_STATE : attempt.outcome.kind,
        ...outcomeFields(attempt.outcome),
      })),
    },
    text: [...heading, ...lines].join('\n'),
  };
}

/** Checks every host at once, settling on the first online one and cancelling the rest. */
async function runTest(context: CommandContext): Promise<CommandResult> {
  const problem = noOperandsProblem(context, 'test');
  if (problem !== undefined) {
    return usageError([problem]);
  }
  const selection = await selectHosts(context);
  if ('result' in selection) {
    return selection.result;
  }

  const settled = new AbortController();
  const options = { ...checkOptions(context.client), signal: AbortSignal.any([context.signal, settled.signal]) };
  let online: StoredHost | undefined;
  const checked = await Promise.all(selection.hosts.map(async (host): Promise<Attempt> => {
    const outcome = await checkHost(host, options);
    if (outcome.kind === 'success' && online === undefined) {
      online = host;
      settled.abort();
    }
    return { host, outcome };
  }));

  return online === undefined
    ? {
      exitCode: ExitCode.noHost,
      data: { error: ClientError.noHost, message: `${NO_HOST_MESSAGE}.`, attempts: checked.map(attemptData) },
      text: NO_HOST_MESSAGE,
    }
    : { exitCode: ExitCode.success, data: { host: online.url }, text: `OK: ${displayHost(online.url)}` };
}

export const statusCommand: Command = {
  path: ['status'],
  summary: 'Check every host and show its state.',
  usage: 'wsnap status [--host <host>]',
  options: ['host'],
  run: runStatus,
};

export const testCommand: Command = {
  path: ['test'],
  summary: 'Check that at least one host works. One line; the exit code says it all.',
  usage: 'wsnap test',
  options: [],
  run: runTest,
};
