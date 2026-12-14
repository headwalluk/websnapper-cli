# websnapper-cli

Repository: public

`wsnap`, a command-line client for websnapper servers. Stores hosts and API keys, fails over
between hosts, saves screenshots. Built for scripts and AI agents first: stable exit codes and
`--json` on every command.

House style: the headwall-node-ts skill.

The server's HTTP contract is `~/Projects/websnapper/docs/api.md`.

Design, requirements and the tracker are in `dev-notes/` (untracked). Start with
`dev-notes/00-project-tracker.md`.

Runtime dependencies: none.

## Commands

- `npm run check`: typecheck, lint, tests. The gate before saying work is done
- `npm run wsnap -- <args>`: run the CLI from source through `tsx`
- `npm run build`: compile to `dist/`, which `bin/wsnap` imports
- Published to npm as `@headwall/websnapper-cli`; `npm pack --dry-run` shows what ships

## Layout

- `src/cli.ts` entry, command registry, error-to-result mapping, Ctrl-C; `src/args.ts` option
  parsing; `src/target.ts` the target URL operand; `src/exit-codes.ts`; `src/commands/*.ts` one
  file per command group; `src/hosts.ts` host URLs; `src/failover.ts` host selection, trying
  hosts in order, failure results; `src/output.ts` sizes, columns and one-line text
- `src/config/env.ts` settings, the only `process.env` reader; `src/config/store.ts` the host
  store, `config.json`
- `src/http/` the only code that makes HTTP requests, lint-enforced: `request.ts` (timeouts),
  `classify.ts` (response → outcome), `websnapper.ts` (routes), `share-report.ts` (report shape)
- `tests/helpers/fake-websnapper.ts` a local stand-in server; tests never touch the network.
  `tests/helpers/run-command.ts` runs a command in-process with a test context
- `tests/` `node:test` through `tsx`
