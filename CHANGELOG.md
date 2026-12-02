# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-02

First release, published to npm as `@headwall/websnapper-cli`:
`npm install -g @headwall/websnapper-cli@latest`.

### Added

- Project scaffold: `wsnap help` and `wsnap version`, `--json` output, option parsing that
  reports every problem at once, and settings read from `WSNAP_*` environment variables
- `wsnap host add <host>`: stores a host and its API key, read from a hidden prompt or, with
  `--key-stdin`, from stdin. `--no-key` for a host in open auth mode. Adding a host again
  replaces its key and keeps its place in the failover order. The key is checked against the
  host's `/v1/viewports` first; a host that rejects it or can't be reached is not saved (exit 4)
  unless `--no-verify` is given
- `wsnap host list`: hosts in failover order, keys masked (`wsk_…a1b2`)
- `wsnap host remove <host>`: by URL or bare host name
- The host store is written atomically, mode `0600` in a `0700` directory, and is refused if
  other users can access it or change its directory, if it belongs to another user, or if it
  is a symbolic link
- A key is not sent over plain `http://` (other than to this machine) unless the host was
  added with `--allow-insecure-key`. `/health` is always asked without the key
- Each command rejects options that don't apply to it
- `wsnap capture <url>`: takes a screenshot with the first working host, passing through every
  `/v1/snapshot` option. Fails over to the next host only when a host is down, busy, rate
  limited, rejects the key or cuts the image off; a failed or refused target stops at once
  (exit 2 or 3). Writes to a new temporary file beside the output and renames it on success, so
  a failed or interrupted capture never leaves a partial file. An empty image counts as a
  failed host. Without `--output`, names the file
  `wsnap-<host>-<date>-<time>.<ext>` and never overwrites one. `--output -` writes to stdout
- Combinations the server would refuse (`--quality` with `--format png`, `--width` alone,
  `--viewport` with a size) are caught before any request is made
- `wsnap status`: every host's state, checking readiness with `/health` and the key with
  `/v1/viewports`
- `wsnap test`: one line, exit 0 when any host works
- `wsnap viewports`: the presets of the first working host
- `--host <host>` on `capture`, `status` and `viewports` to use one host only
- Ctrl-C stops requests in flight, deletes any `.part` file and exits 130
- Documentation in `docs/`: getting started, command reference with exit codes, configuration,
  JSON output for scripts and agents, development
- Control characters in text from a server are shown escaped, so they can't affect the
  terminal
- `--json` still writes one object if `wsnap` hits a bug (`unexpected_error`, details on
  stderr), and a failed `host add` check always has a `message`

[Unreleased]: https://github.com/headwalluk/websnapper-cli/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/headwalluk/websnapper-cli/releases/tag/v1.0.0
