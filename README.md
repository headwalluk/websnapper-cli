# websnapper-cli

[![npm](https://img.shields.io/npm/v/@headwall/websnapper-cli)](https://www.npmjs.com/package/@headwall/websnapper-cli) ![Node 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen) ![MIT](https://img.shields.io/badge/licence-MIT-blue)

`wsnap` is a command-line client for [websnapper](https://github.com/headwalluk/websnapper)
screenshot servers. It stores your servers and API keys, takes screenshots, checks how pages
preview when shared on Facebook, WhatsApp and X, and moves on to the next server when one is
down or busy.

It is built for scripts and AI agents first: every command takes `--json` and writes one
JSON object, exit codes say exactly what failed, and a capture that fails never leaves a
partial file behind. It is just as usable by hand.

```sh
npm install -g @headwall/websnapper-cli@latest
```

Needs Node 22 or later. The same command upgrades it.

```
$ wsnap host add snap.example.com
Enter your API key (not shown):
Configured

$ wsnap capture https://example.com/
Screenshot saved as wsnap-example.com-20261202-150419.png 895 KB
```

## Documentation

Using wsnap:

- [Getting started](docs/getting-started.md): install, add a host, take a screenshot,
  check a share preview
- [Command reference](docs/cli.md): every command and option, and the exit codes
- [Configuration](docs/configuration.md): the host store and environment variables

Scripts and AI agents:

- [JSON output](docs/json-output.md): the `--json` object for every command, error codes and
  outcomes

Developers:

- [Development](docs/development.md): setup, layout, how responses are classified, tests
- [Changelog](CHANGELOG.md)

## Licence

MIT. See [LICENSE](LICENSE).
