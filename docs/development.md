# Development

## Setup

Node 22 or later (`.nvmrc` follows the current LTS).

```sh
npm ci
npm run check            # typecheck, lint, tests: run before calling work done
npm run wsnap -- status  # run the CLI from source through tsx
npm run build            # compile to dist/, which bin/wsnap runs
npm link                 # optional: put this checkout's wsnap on your PATH
```

There are no runtime dependencies, and new ones need a strong case: HTTP, argument parsing,
the hidden prompt and the logger are all built on `node:` modules.

## Layout

| Path | What it does |
|---|---|
| `src/cli.ts` | Entry point: parses arguments, finds the command, prints text or JSON, sets the exit code. Handles Ctrl-C and a closed stdout |
| `src/args.ts` | Option parsing on `node:util`'s `parseArgs`, collecting every problem |
| `src/commands/` | One file per command group. A command returns `{ exitCode, data, text }` and never prints |
| `src/target.ts` | Checking the target URL a command was given |
| `src/failover.ts` | Choosing hosts, trying them in order, and the results when they fail |
| `src/hosts.ts` | Host URLs: normalising, matching, display, key masking |
| `src/prompt.ts` | Reading an API key: the hidden prompt and `--key-stdin` |
| `src/output.ts` | Sizes, columns, and making server text safe to print |
| `src/http/request.ts` | The only HTTP client: `node:http(s)` with a connect timeout and an overall timeout |
| `src/http/classify.ts` | Turns a response or network error into an outcome |
| `src/http/websnapper.ts` | The server's routes |
| `src/http/share-report.ts` | The parts of a share report `wsnap` reads, and the check that a response is one |
| `src/config/env.ts` | Settings. The only code that reads `process.env` |
| `src/config/store.ts` | The host store: validation, permissions, atomic writes |
| `tools/eslint-plugin-house/` | Project lint rules, with their own tests |

Lint enforces two boundaries: only `src/config/env.ts` reads `process.env`, and only
`src/http/` makes HTTP requests.

## How a response is classified

Every request to a host ends as one outcome, decided by `src/http/classify.ts` from the status and
headers, then by the code that reads the body:

| Response | Outcome | Next host? |
|---|---|---|
| Connection failed or timed out, before or during the body | `unreachable` | yes |
| Any status **without** an `X-Websnapper-Error` header | `unhealthy` | yes |
| 200 with the content type the route promises | `success` | |
| 200 with any other content type, an empty image, or JSON that isn't what the route promises | `unhealthy` | yes |
| 200 with a share report over 16 MB | `target_failed` | no |
| 401 `unauthorised` | `bad_key` | yes |
| 429 `rate_limited` | `rate_limited` | yes |
| 503 `unavailable` | `busy` | yes |
| 500, 404, 405, or an unknown code | `unhealthy` | yes |
| 502 `upstream_error`, 504 `upstream_timeout` | `target_failed` | no |
| 400 `invalid_request`, 403 `url_blocked` | `refused` | no |

The header decides whether websnapper sent the response at all. A reverse proxy answers 502
when websnapper is down, the same status websnapper uses for a failed target, so the status
alone can't tell them apart. An error's text (the `<p>` of an HTML page, or the `message` of the
JSON that `/v1/share-preview` sends) is shown only when the header is present. If an error body
is cut off in transit, the outcome its status and header gave stands; only the message is lost.

A share report over 16 MB is a `target_failed` with `wsnap`'s own code, `report_too_large`: the
page is the cause, so another host would do no better.

Target failures and refusals are never retried on another host: the same request would fail
the same way everywhere, and the server counts 400 and 403 towards a temporary ban.

## Tests

`node:test` through `tsx`. Tests never touch the network: `tests/helpers/fake-websnapper.ts`
starts a local stand-in server that each test scripts to answer as it needs, plus helpers for a
refused port and a server that accepts connections and never answers.
`tests/helpers/run-command.ts` runs a command in-process with a test context; `tests/cli.test.ts`
runs the real process for what only shows end to end (exit codes, Ctrl-C, stdout).

`tests/docs.test.ts` checks that every exit code, error code, outcome and command usage
appears in these docs.

## Releases

Published to npm as `@headwall/websnapper-cli`. The package holds `bin/`, `dist/` (without
source maps), `CHANGELOG.md`, `README.md` and `LICENSE`; `npm pack --dry-run` lists it.
`prepack` rebuilds `dist/` from empty, so nothing stale ships, and `prepublishOnly` runs
`npm run check`.

Before a release: `npm outdated`, and `npm audit --omit=dev` must be clean. Versions follow
semantic versioning, and [CHANGELOG.md](../CHANGELOG.md) is kept up to date in each change.

1. Move the `[Unreleased]` entries under the new version and date; bump `package.json`
2. Commit, tag `vX.Y.Z`, push the commit and the tag
3. `npm publish`, then a GitHub release from the tag with the changelog entry as notes
