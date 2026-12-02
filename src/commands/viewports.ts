import type { Command, CommandContext, CommandResult } from '../command.js';
import { ExitCode } from '../exit-codes.js';
import { failureResult, selectHosts, tryHosts } from '../failover.js';
import { displayHost } from '../hosts.js';
import { checkOptions, fetchViewports } from '../http/websnapper.js';
import { columns } from '../output.js';
import { usageError } from '../results.js';

/** Lists the viewport presets offered by the first working host. */
async function runViewports(context: CommandContext): Promise<CommandResult> {
  if (context.operands.length > 0) {
    return usageError([`viewports takes no arguments; got: ${context.operands.join(' ')}.`]);
  }
  const selection = await selectHosts(context);
  if ('result' in selection) {
    return selection.result;
  }

  const options = checkOptions(context.client);
  const { last, attempts } = await tryHosts(selection.hosts, context, (host) => fetchViewports(host, options));
  let result: CommandResult;
  if (last.outcome.kind === 'success' && last.viewports !== undefined) {
    const rows = last.viewports.map((viewport) => [viewport.slug, viewport.label, `${viewport.width}×${viewport.height}`]);
    result = {
      exitCode: ExitCode.success,
      data: { host: last.host.url, viewports: last.viewports },
      text: [`Viewports on ${displayHost(last.host.url)}:`, ...columns(rows)].join('\n'),
    };
  } else {
    result = failureResult(last, attempts);
  }
  return result;
}

export const viewportsCommand: Command = {
  path: ['viewports'],
  summary: 'List the viewport presets of the first working host.',
  usage: 'wsnap viewports [--host <host>]',
  options: ['host'],
  run: runViewports,
};
