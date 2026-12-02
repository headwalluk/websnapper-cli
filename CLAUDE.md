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

## Layout

- `src/cli.ts` entry and dispatch; `src/args.ts` option parsing; `src/exit-codes.ts`
- `src/config/env.ts` settings, the only `process.env` reader; `src/config/store.ts` the host
  store, `config.json` (from M2)
- `src/http/` the only code that makes HTTP requests, lint-enforced (from M3)
- `tests/` `node:test` through `tsx`
