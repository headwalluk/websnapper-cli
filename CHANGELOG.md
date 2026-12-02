# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
  other users can access it or it belongs to another user
- Each command rejects options that don't apply to it
