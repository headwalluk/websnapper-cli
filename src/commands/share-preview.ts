import type { Command, CommandContext, CommandResult } from '../command.js';
import { ExitCode } from '../exit-codes.js';
import { failureResult, selectHosts, tryHosts } from '../failover.js';
import { displayHost, type StoredHost } from '../hosts.js';
import type { ShareCheck, SharePlatform, ShareReport } from '../http/share-report.js';
import { fetchShareReport } from '../http/websnapper.js';
import { columns, flattenWhitespace } from '../output.js';
import { usageError } from '../results.js';
import { parseTarget } from '../target.js';

/** The user agents the server can fetch the page as. */
const CRAWLERS = ['websnapper', 'facebookexternalhit', 'twitterbot', 'linkedinbot', 'slackbot', 'whatsapp'] as const;
const PROBLEM_LEVELS = ['error', 'warning'];
const ERROR_LEVEL = 'error';
const LARGE_CARD = 'large';
/** The check group that only concerns X, and X's platform ID. Its checks carry no platforms. */
const TWITTER_GROUP = 'twitter';
const X_PLATFORM = 'x';

/** A share-preview request checked as far as the client can. */
interface SharePlan {
  query: URLSearchParams;
  /** The --platform IDs; undefined for every platform in the report. */
  wanted: string[] | undefined;
}

/** Checks the arguments and builds the plan, or lists every problem. */
function planSharePreview(context: CommandContext): SharePlan | { problems: string[] } {
  const { platform, ua } = context.args.strings;
  const parsed = parseTarget(context.operands, sharePreviewCommand.usage);
  const problems = 'problem' in parsed ? [parsed.problem] : [];
  const query = new URLSearchParams('target' in parsed ? { url: parsed.target.href } : {});
  const wanted = platform?.split(',').map((id) => id.trim().toLowerCase());

  if (wanted?.includes('') === true) {
    problems.push(`--platform needs platform IDs separated by commas, such as facebook,whatsapp; got "${platform}".`);
  }
  if (ua !== undefined) {
    if (!(CRAWLERS as readonly string[]).includes(ua)) {
      problems.push(`--ua must be ${CRAWLERS.join(', ')}; got "${ua}".`);
    }
    query.set('ua', ua);
  }
  return problems.length > 0 ? { problems } : { query, wanted };
}

/** True when a check concerns the page as a whole or one of the wanted platforms. */
function concerns(check: ShareCheck, wanted: readonly string[]): boolean {
  return (check.group !== TWITTER_GROUP || wanted.includes(X_PLATFORM))
    && (check.platforms === undefined || check.platforms.some((id) => wanted.includes(id)));
}

/** A platform's table row: its name, its card, and any cropping and reason. */
function platformRow({ label, card, crop, reason }: SharePlatform): string[] {
  const details = [
    ...(crop === null || crop.percent === 0 ? [] : [`${crop.percent}% of the ${crop.axis} cropped`]),
    ...(reason === null ? [] : [reason]),
  ];
  return [label, card, details.join('; ')].map(flattenWhitespace);
}

/** The page's address for people to read, without credentials or query values, which may be secret. */
function displayPage(address: string): string {
  const { origin, pathname, search } = new URL(address);
  return `${origin}${pathname}${search === '' ? '' : '?…'}`;
}

/** The human report: a row per platform, the errors and warnings, and the verdict. */
function reportText(host: StoredHost, report: ShareReport, platforms: SharePlatform[], problems: ShareCheck[], previewsWell: boolean): string {
  return [
    `Share preview of ${displayPage(report.final_url)} (via ${displayHost(host.url)}):`,
    ...columns(platforms.map(platformRow)).map((line) => `  ${line}`.trimEnd()),
    problems.length === 0 ? 'No errors or warnings.' : 'Errors and warnings:',
    ...columns(problems.map((check) => [check.level, check.message].map(flattenWhitespace))).map((line) => `  ${line}`),
    `Previews well: ${previewsWell ? 'yes' : 'no'}`,
  ].join('\n');
}

/** Exit 0 with the report narrowed to the wanted platforms, or a usage error for an ID it doesn't have. */
function reportResult(host: StoredHost, report: ShareReport, wanted: string[] | undefined): CommandResult {
  const available = Object.keys(report.platforms);
  const unknown = (wanted ?? []).filter((id) => !available.includes(id));
  if (unknown.length > 0) {
    return usageError([`--platform: no "${unknown.join('", "')}" in the report. It covers ${available.join(', ')}.`]);
  }

  const selected = Object.entries(report.platforms).filter(([id]) => wanted === undefined || wanted.includes(id));
  const problems = report.checks.filter((check) => PROBLEM_LEVELS.includes(check.level) && (wanted === undefined || concerns(check, wanted)));
  const previewsWell = selected.every(([, platform]) => platform.card === LARGE_CARD) && !problems.some((check) => check.level === ERROR_LEVEL);
  return {
    exitCode: ExitCode.success,
    data: {
      host: host.url,
      previewsWell,
      platforms: selected.map(([id]) => id),
      cards: Object.fromEntries(selected.map(([id, platform]) => [id, platform.card])),
      problems: problems.map(({ id, level, message, value, platforms }) => ({ id, level, message, value, platforms })),
      report,
    },
    text: reportText(host, report, selected.map(([, platform]) => platform), problems, previewsWell),
  };
}

/** Checks how a page previews when shared, with the first working host. */
async function runSharePreview(context: CommandContext): Promise<CommandResult> {
  const plan = planSharePreview(context);
  if ('problems' in plan) {
    return usageError(plan.problems);
  }
  const selection = await selectHosts(context);
  if ('result' in selection) {
    return selection.result;
  }

  const { last, attempts } = await tryHosts(selection.hosts, context, (host) => fetchShareReport(host, plan.query, context.client));
  return last.outcome.kind === 'success' && last.report !== undefined
    ? reportResult(last.host, last.report, plan.wanted)
    : failureResult(last, attempts);
}

export const sharePreviewCommand: Command = {
  path: ['share-preview'],
  summary: 'Check how a page previews on Facebook, WhatsApp and X.',
  usage: 'wsnap share-preview <url> [--platform <id>[,<id>...]] [--ua <crawler>] [--host <host>]',
  options: ['host', 'platform', 'ua'],
  run: runSharePreview,
};
