import { parseArgs as parseArgsTokens } from 'node:util';

/** Every option wsnap accepts. All are accepted before or after the command. */
const OPTIONS = {
  'json': { type: 'boolean' },
  'quiet': { type: 'boolean', short: 'q' },
  'help': { type: 'boolean', short: 'h' },
  'host': { type: 'string' },
  'output': { type: 'string', short: 'o' },
  'connect-timeout': { type: 'string' },
  'timeout': { type: 'string' },
  'viewport': { type: 'string' },
  'width': { type: 'string' },
  'height': { type: 'string' },
  'full': { type: 'boolean' },
  'format': { type: 'string' },
  'quality': { type: 'string' },
  'wait': { type: 'string' },
  'delay': { type: 'string' },
  'color-scheme': { type: 'string' },
  'platform': { type: 'string' },
  'ua': { type: 'string' },
  'key-stdin': { type: 'boolean' },
  'no-key': { type: 'boolean' },
  'no-verify': { type: 'boolean' },
  'allow-insecure-key': { type: 'boolean' },
} as const satisfies Record<string, { type: 'string' | 'boolean'; short?: string }>;

export type OptionName = keyof typeof OPTIONS;

/** Options every command accepts. */
export const GLOBAL_OPTIONS: readonly OptionName[] = ['json', 'quiet', 'help', 'connect-timeout', 'timeout'];
export type StringOptionName = { [Name in OptionName]: (typeof OPTIONS)[Name]['type'] extends 'string' ? Name : never }[OptionName];
export type BooleanOptionName = Exclude<OptionName, StringOptionName>;

export interface ParsedArgs {
  /** Positional words: the command, its subcommand and arguments. */
  words: string[];
  strings: Partial<Record<StringOptionName, string>>;
  flags: Set<BooleanOptionName>;
  /** Every argument problem found, for one usage error. */
  problems: string[];
}

/** Narrows a token name to a known option. */
function isOptionName(name: string): name is OptionName {
  return Object.hasOwn(OPTIONS, name);
}

/** Option names by their one-letter forms. */
const SHORT_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(OPTIONS).flatMap(([name, definition]) => ('short' in definition ? [[definition.short, name]] : [])),
);

/** The boolean option a swallowed value names (--json, -q), so it still takes effect. */
function swallowedFlag(value: string): BooleanOptionName | undefined {
  const name = value.startsWith('--') ? value.slice(2).split('=')[0] ?? '' : SHORT_NAMES[value.slice(1)] ?? '';
  return isOptionName(name) && OPTIONS[name].type === 'boolean' ? name as BooleanOptionName : undefined;
}

/** Splits argv into words and options, collecting every problem rather than stopping at the first. */
export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { words: [], strings: {}, flags: new Set(), problems: [] };
  const { tokens } = parseArgsTokens({ args: argv, options: OPTIONS, strict: false, allowPositionals: true, tokens: true });

  for (const token of tokens) {
    if (token.kind === 'positional') {
      parsed.words.push(token.value);
      continue;
    }
    if (token.kind !== 'option') {
      // The "--" terminator: what follows arrives as positionals.
      continue;
    }
    const { name, rawName, value, inlineValue } = token;
    if (!isOptionName(name)) {
      parsed.problems.push(`Unknown option ${rawName}.`);
    } else if (OPTIONS[name].type === 'boolean') {
      if (inlineValue === true) {
        parsed.problems.push(`${rawName} takes no value.`);
      }
      parsed.flags.add(name as BooleanOptionName);
    } else if (value === undefined) {
      parsed.problems.push(`${rawName} needs a value.`);
    } else if (inlineValue !== true && value.length > 1 && value.startsWith('-')) {
      // Non-strict parsing hands the next option over as this one's value.
      parsed.problems.push(`${rawName} needs a value; got option ${value}. Use ${rawName}=${value} if that is the value.`);
      // Non-strict parsing consumed it as a value; honour it as well, so --json still gets JSON.
      const flag = swallowedFlag(value);
      if (flag !== undefined) {
        parsed.flags.add(flag);
      }
    } else if (parsed.strings[name as StringOptionName] !== undefined) {
      parsed.problems.push(`${rawName} is given more than once.`);
    } else {
      parsed.strings[name as StringOptionName] = value;
    }
  }
  return parsed;
}

/** Every option given on the line, as typed names, for checking against what a command accepts. */
export function givenOptions(args: ParsedArgs): OptionName[] {
  return [...Object.keys(args.strings) as StringOptionName[], ...args.flags];
}
