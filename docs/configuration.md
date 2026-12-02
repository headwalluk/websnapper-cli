# Configuration

Two things configure `wsnap`: the **host store**, a file `wsnap host` commands write, and a few
optional **environment variables**.

## The host store

`$XDG_CONFIG_HOME/wsnap/config.json`, or `~/.config/wsnap/config.json` when `XDG_CONFIG_HOME`
is unset. `WSNAP_CONFIG` names another file.

```json
{
  "version": 1,
  "hosts": [
    { "url": "https://snap.example.com", "key": "wsk_…", "addedAt": "2026-12-02T10:00:00.000Z" },
    { "url": "http://192.0.2.10:8080", "addedAt": "2026-12-02T10:05:00.000Z" },
    { "url": "http://192.0.2.11:8080", "key": "wsk_…", "addedAt": "2026-12-02T10:10:00.000Z", "allowInsecureKey": true }
  ]
}
```

- Hosts are tried in the order listed. A host without `key` is in open mode
- A key may contain only letters, digits and `- . _ ~ + /`, with any `=` at the end: what an
  HTTP `Authorization` header can carry. websnapper's keys always fit
- A key for a plain `http://` host (other than this machine) needs `"allowInsecureKey": true`,
  which `wsnap host add --allow-insecure-key` sets
- Use `wsnap host add` and `wsnap host remove` rather than editing it. If you do edit it, an
  unknown field, a repeated URL or a malformed value is reported with every problem at once,
  and nothing runs until it is fixed
- It holds API keys, so `wsnap` creates it readable only by you (mode `0600`, in a `0700`
  directory). It refuses to read it if other users can, or if other users can write to its
  directory (and so replace it), with the `chmod` command that fixes it
- The file must be a regular file: `wsnap` doesn't follow a symbolic link at its path
- It also refuses a file or directory owned by another user. That usually means
  `sudo wsnap host add` created it as root; the message gives the `chown` command that fixes it
- Writes are atomic: a new copy is written and renamed over the old one, so an interrupted
  write never leaves a half-written file. `host add` reads the file again just before writing,
  so a host change made while it waited for the key or the server isn't undone

## Environment variables

All optional. `wsnap` reads them from the environment only and never loads a `.env` file: set
them in your shell profile, or for one run (`WSNAP_LOG_LEVEL=debug wsnap status`).
[`.env.sample`](../.env.sample) lists them with their defaults.

| Variable | Default | Meaning |
|---|---|---|
| `WSNAP_CONFIG` | see above | Absolute path of the host store |
| `WSNAP_CONNECT_TIMEOUT_MS` | `5000` | How long to wait for a connection to each host, 100 to 60000. Short, so a dead host is passed over quickly. `--connect-timeout` overrides it |
| `WSNAP_TIMEOUT_MS` | `90000` | How long to wait for each host's whole response, 100 to 600000. Long, because the server may queue a capture before rendering it. `--timeout` overrides it |
| `WSNAP_LOG_LEVEL` | `warn` | Diagnostics on stderr: `warn`, `info` or `debug`. `info` shows each move to the next host. Errors are always written |

The connect timeout can't be longer than the overall timeout. `status`, `test`, `viewports` and
the check in `host add` render nothing, so they wait at most 10 seconds for a response whatever
the overall timeout says.

A misspelt variable starting `WSNAP_` is reported as an error rather than ignored, and every
problem with the settings is listed at once (exit 1, `config_error`).
