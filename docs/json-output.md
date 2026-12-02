# JSON output

For scripts and AI agents. With `--json`, every command writes exactly one JSON object to
stdout, on success and on failure, and nothing else. Branch on `exitCode` or `error`, never on
`message`, which is for people and may change.

Every object has:

| Field | Meaning |
|---|---|
| `ok` | `true` when `exitCode` is 0 |
| `exitCode` | The process exit code ([the table](cli.md#exit-codes)) |

A failure also has:

| Field | Meaning |
|---|---|
| `error` | A stable code, from the tables below |
| `message` | What went wrong, in words |
| `problems` | For `usage`, `config_error`, `write_error`, `unknown_host`, `not_configured` and `unexpected_error`: one string per problem. `message` is them joined |

Fields marked optional below are left out, not set to `null`, when there is nothing to report.

## Success, by command

### capture

```json
{ "ok": true, "exitCode": 0, "host": "https://snap.example.com", "path": "wsnap-example.com-20261202-150419.png",
  "bytes": 895012, "contentType": "image/png", "finalUrl": "https://example.com/", "upstreamStatus": 200, "renderMs": 812 }
```

`finalUrl` (after redirects), `upstreamStatus` (what the target answered) and `renderMs` are
optional: they come from the server's response headers.

### status

```json
{ "ok": true, "exitCode": 0, "hosts": [
  { "host": "https://snap.example.com", "state": "online" },
  { "host": "https://snap2.example.com", "state": "busy", "retryAfter": 5 } ] }
```

`state` is `online` or one of the [outcomes](#outcomes). When no host is online the exit code
is 4 and the object also has `error: "no_host"` and `message`; `hosts` is still there.

### test

```json
{ "ok": true, "exitCode": 0, "host": "https://snap.example.com" }
```

### viewports

```json
{ "ok": true, "exitCode": 0, "host": "https://snap.example.com", "viewports": [
  { "slug": "desktop", "label": "Desktop", "width": 1920, "height": 1080, "deviceScaleFactor": 1, "isMobile": false } ] }
```

Each viewport is passed on as the server sent it.

### host add, host list, host remove

```json
{ "ok": true, "exitCode": 0, "host": "https://snap.example.com", "verified": true, "replaced": false }
{ "ok": true, "exitCode": 0, "hosts": [ { "url": "https://snap.example.com", "key": "wsk_…a1b2", "addedAt": "2026-12-02T10:00:00.000Z" } ] }
{ "ok": true, "exitCode": 0, "host": "https://snap.example.com" }
```

`verified` is `false` with `--no-verify`; `replaced` is `true` when the host was already
configured. In `host list`, `key` is masked, or `null` for a host without one.

### version, help

```json
{ "ok": true, "exitCode": 0, "version": "1.0.0" }
{ "ok": true, "exitCode": 0, "usage": "…" }
```

## Failures

### The target failed, or the request was refused

The server's own code is the `error`, and `message` is the server's explanation.

```json
{ "ok": false, "exitCode": 2, "error": "upstream_error", "message": "Target returned 404 Not Found.",
  "host": "https://snap.example.com", "upstreamStatus": 404 }
```

| `error` | Exit | Meaning |
|---|---|---|
| `upstream_error` | 2 | The target answered with an error (`upstreamStatus`), or couldn't be reached |
| `upstream_timeout` | 2 | The target didn't finish loading in time |
| `invalid_request` | 3 | The server refused the parameters; `message` lists every problem |
| `url_blocked` | 3 | The server's URL policy refuses the target |

### No working host

```json
{ "ok": false, "exitCode": 4, "error": "no_host", "message": "No working websnapper host.",
  "attempts": [
    { "host": "https://snap.example.com", "outcome": "unreachable", "detail": "ECONNREFUSED" },
    { "host": "https://snap2.example.com", "outcome": "busy", "retryAfter": 5 } ] }
```

One attempt per host tried, in order. When every host was `busy` or `rate_limited`, the object
also has `retryAfter`: the soonest any host said to try again, in seconds.

### Client errors

| `error` | Exit | Meaning |
|---|---|---|
| `usage` | 1 | Bad arguments or options |
| `config_error` | 1 | A setting or the host store is invalid, unreadable, or readable by other users |
| `write_error` | 1 | The output file or the host store can't be written |
| `not_configured` | 1 | No hosts are configured |
| `unknown_host` | 1 | `--host` or `host remove` matched no configured host, or more than one |
| `verify_failed` | 4 | `host add` checked the host and it failed; nothing was saved. Has `host`, `outcome` and the outcome's fields |
| `no_host` | 4 | Every host failed (above) |
| `interrupted` | 130 | Ctrl-C |
| `unexpected_error` | 1 | A bug in `wsnap`. The details are on stderr |

## Outcomes

How one request to one host went. They appear as `outcome` in `attempts` and `verify_failed`,
and as `state` in `status`.

| Outcome | Meaning | Optional fields |
|---|---|---|
| `unreachable` | No connection, or no complete response in time | `detail`: a system error code such as `ECONNREFUSED`, or `connect_timeout`, `timeout`, `interrupted`; prefixed `body_interrupted: ` when the image was cut off part way |
| `unhealthy` | Something answered, but not websnapper, or websnapper failed internally | `detail`, `message` |
| `bad_key` | The server rejected the key | `message` |
| `rate_limited` | Too many requests from this address, or a temporary ban | `retryAfter` (seconds), `message` |
| `busy` | Starting up, or every browser slot is in use | `retryAfter` (seconds), `message` |
| `target_failed` | The target failed. Reported as the `error` above, not as an attempt | |
| `refused` | The request was refused. Reported as the `error` above, not as an attempt | |
