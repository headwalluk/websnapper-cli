# websnapper-cli

`wsnap`, a command-line client for [websnapper](https://github.com/headwalluk/websnapper)
screenshot servers. It stores hosts and API keys, fails over between hosts, and saves
screenshots. Built for scripts and AI agents first: stable exit codes and `--json` on every
command.

Work in progress: not yet usable.

## Install

Needs Node 22 or later.

```sh
npm ci && npm run build
sudo ln -s "$PWD/bin/wsnap" /usr/local/bin/wsnap
```

## Licence

MIT. See [LICENSE](LICENSE).
