import type { Command, CommandContext, CommandResult } from '../command.js';
import { keyProblem, loadStore, saveStore } from '../config/store.js';
import { ExitCode } from '../exit-codes.js';
import { displayHost, findHost, maskKey, normaliseHostUrl, sendsKeyInClear, type StoredHost } from '../hosts.js';
import { describeOutcome, outcomeFields, type Outcome } from '../http/classify.js';
import { checkOptions, fetchViewports } from '../http/websnapper.js';
import { columns, hostCountHeading } from '../output.js';
import { InterruptedError, readAllInput, readHiddenLine } from '../prompt.js';
import { ClientError, localError, usageError } from '../results.js';

const KEY_PROMPT = 'Enter your API key (not shown): ';
const NO_KEY_LABEL = '(no key)';

/** Checks there is exactly one host operand; returns a problem otherwise. */
function singleHostProblem(operands: string[], usage: string): string | undefined {
  let problem: string | undefined;
  if (operands.length === 0) {
    problem = `Give a host: ${usage}`;
  } else if (operands.length > 1) {
    problem = `Give one host; got ${operands.length}: ${operands.join(' ')}.`;
  }
  return problem;
}

/** Reads the key the way the flags ask: none, all of stdin, or a hidden prompt. Empty means none. */
async function readKey(context: CommandContext): Promise<string | undefined> {
  let key = '';
  if (context.args.flags.has('key-stdin')) {
    key = await readAllInput(context.stdin, context.signal);
  } else if (!context.args.flags.has('no-key')) {
    key = await readHiddenLine(KEY_PROMPT, context.stdin, context.stderr, context.signal);
  }
  return key === '' ? undefined : key;
}

/** Problems with host add's arguments, found before anything is read or prompted for. */
function hostAddProblems(context: CommandContext): string[] {
  const problems: string[] = [];
  const operandProblem = singleHostProblem(context.operands, hostAddCommand.usage);
  const keyStdin = context.args.flags.has('key-stdin');
  const noKey = context.args.flags.has('no-key');
  const allowInsecureKey = context.args.flags.has('allow-insecure-key');
  const normalised = operandProblem === undefined ? normaliseHostUrl(context.operands[0] ?? '') : undefined;
  const inClear = normalised !== undefined && 'url' in normalised && sendsKeyInClear(normalised.url);
  if (operandProblem !== undefined) {
    problems.push(operandProblem);
  } else if (normalised !== undefined && 'problem' in normalised) {
    problems.push(normalised.problem);
  }
  if (inClear && !noKey && !allowInsecureKey) {
    problems.push('That is a plain http:// address, so the API key would cross the network unencrypted. '
      + 'Use https://, --no-key for a host without a key, or --allow-insecure-key to send it anyway.');
  } else if (allowInsecureKey && (noKey || (normalised !== undefined && 'url' in normalised && !inClear))) {
    problems.push('--allow-insecure-key applies only to a key for a plain http:// host other than this machine.');
  }
  if (keyStdin && noKey) {
    problems.push('Use --key-stdin or --no-key, not both.');
  } else if (!keyStdin && !noKey && context.stdin.isTTY !== true) {
    problems.push('No terminal to prompt for the API key. Use --key-stdin to read it from stdin, or --no-key for a host without one.');
  }
  return problems;
}

/** Adds a host, or replaces the key of one already configured, keeping its place in the order. */
async function runHostAdd(context: CommandContext): Promise<CommandResult> {
  const problems = hostAddProblems(context);
  if (problems.length > 0) {
    return usageError(problems);
  }

  const normalised = normaliseHostUrl(context.operands[0] ?? '');
  const url = 'url' in normalised ? normalised.url : '';
  // Loaded up front so a broken store is reported before the prompt.
  await loadStore(context.settings.configPath, context.currentUid);
  const key = await readKey(context);
  const badKey = key === undefined ? undefined : keyProblem(key);
  const entry: StoredHost = {
    url,
    ...(key === undefined ? {} : { key }),
    addedAt: context.now().toISOString(),
    ...(key !== undefined && context.args.flags.has('allow-insecure-key') ? { allowInsecureKey: true as const } : {}),
  };
  const verify = !context.args.flags.has('no-verify');
  const verification = badKey === undefined && verify ? (await fetchViewports(entry, checkOptions(context.client))).outcome : undefined;
  let result: CommandResult;

  if (badKey !== undefined) {
    result = usageError([badKey]);
  } else if (verification !== undefined && verification.kind !== 'success') {
    result = verifyFailure(url, verification);
  } else {
    const replaced = await saveHost(context, entry);
    result = { exitCode: ExitCode.success, data: { host: url, verified: verify, replaced }, text: 'Configured' };
  }
  return result;
}

/** Re-reads the store and adds the entry, or replaces the host in place keeping its addedAt; true when replaced. */
async function saveHost(context: CommandContext, entry: StoredHost): Promise<boolean> {
  // Read again after the prompt and the check, so a host command that ran meanwhile isn't undone.
  const store = await loadStore(context.settings.configPath, context.currentUid);
  const existing = store.hosts.find((host) => host.url === entry.url);
  const saved = existing === undefined ? entry : { ...entry, addedAt: existing.addedAt };
  const hosts = existing === undefined ? [...store.hosts, saved] : store.hosts.map((host) => (host === existing ? saved : host));
  if (context.signal.aborted) {
    throw new InterruptedError();
  }
  await saveStore(context.settings.configPath, { ...store, hosts });
  return existing !== undefined;
}

/** The result when the host fails the /v1/viewports check: nothing saved, exit 4. */
function verifyFailure(url: string, outcome: Outcome): CommandResult {
  const lines = [`Not saved. ${displayHost(url)}: ${describeOutcome(outcome)}`];
  if ('message' in outcome && outcome.message !== undefined) {
    lines.push(`The server said: ${outcome.message}`);
  }
  if (outcome.kind !== 'bad_key') {
    lines.push('Use --no-verify to save it anyway.');
  }
  return {
    exitCode: ExitCode.noHost,
    data: { error: ClientError.verifyFailed, host: url, outcome: outcome.kind, ...outcomeFields(outcome), message: 'message' in outcome && outcome.message !== undefined ? outcome.message : lines[0] },
    text: lines.join('\n'),
  };
}

/** Lists configured hosts in failover order, with keys masked. */
async function runHostList(context: CommandContext): Promise<CommandResult> {
  if (context.operands.length > 0) {
    return usageError([`host list takes no arguments; got: ${context.operands.join(' ')}.`]);
  }
  const { hosts } = await loadStore(context.settings.configPath, context.currentUid);
  const lines = columns(hosts.map((host) => [displayHost(host.url), host.key === undefined ? NO_KEY_LABEL : maskKey(host.key)]));
  return {
    exitCode: ExitCode.success,
    data: { hosts: hosts.map((host) => ({ url: host.url, key: host.key === undefined ? null : maskKey(host.key), addedAt: host.addedAt })) },
    text: [hostCountHeading(hosts.length), ...lines].join('\n'),
  };
}

/** Removes one configured host, matched by URL or bare host name. */
async function runHostRemove(context: CommandContext): Promise<CommandResult> {
  const operandProblem = singleHostProblem(context.operands, hostRemoveCommand.usage);
  if (operandProblem !== undefined) {
    return usageError([operandProblem]);
  }
  const store = await loadStore(context.settings.configPath, context.currentUid);
  const found = findHost(store.hosts, context.operands[0] ?? '');
  let result: CommandResult;

  if ('problem' in found) {
    result = localError(ClientError.unknownHost, [found.problem]);
  } else {
    await saveStore(context.settings.configPath, { ...store, hosts: store.hosts.filter((host) => host !== found.host) });
    result = { exitCode: ExitCode.success, data: { host: found.host.url }, text: `Removed ${displayHost(found.host.url)}` };
  }
  return result;
}

export const hostAddCommand: Command = {
  path: ['host', 'add'],
  summary: 'Add a host, or replace its key. Checks the key first.',
  usage: 'wsnap host add <host> [--key-stdin | --no-key] [--allow-insecure-key] [--no-verify]',
  options: ['key-stdin', 'no-key', 'allow-insecure-key', 'no-verify'],
  run: runHostAdd,
};

export const hostListCommand: Command = {
  path: ['host', 'list'],
  summary: 'List hosts in failover order.',
  usage: 'wsnap host list',
  options: [],
  run: runHostList,
};

export const hostRemoveCommand: Command = {
  path: ['host', 'remove'],
  summary: 'Remove a host.',
  usage: 'wsnap host remove <host>',
  options: [],
  run: runHostRemove,
};
