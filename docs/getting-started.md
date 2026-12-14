# Getting started

`wsnap` talks to one or more [websnapper](https://github.com/headwalluk/websnapper) servers.
You need the address of at least one server and, unless it runs in open mode, an API key for
it. The server's operator creates keys.

## Install

Needs Node 22 or later. `wsnap` has no runtime dependencies.

```sh
npm install -g @headwall/websnapper-cli@latest
wsnap version
```

Run the same command to upgrade. `npm uninstall -g @headwall/websnapper-cli` removes it; your
hosts and keys stay in the [host store](configuration.md#the-host-store) until you delete it.

With Node from a version manager such as nvm, no `sudo` is needed. If your global npm
directory needs `sudo` to install, `wsnap` itself still runs as your own user: don't run
`sudo wsnap host add`, or the host store ends up owned by root.

## Add a host

```sh
wsnap host add snap.example.com
```

`wsnap` asks for the API key without showing it, checks it against the server, and saves the
host only if the server accepts it. A bare name means `https://`; give a full URL for anything
else (`http://192.0.2.10:8080`, or a path prefix such as `https://example.com/snap`).

A key is only sent over plain `http://` (other than to this machine) if you add
`--allow-insecure-key`, since anyone on the network path could read it. Prefer `https://`.

In a script, or anywhere without a terminal, give the key on stdin instead:

```sh
wsnap host add snap.example.com --key-stdin < keyfile
```

A server in open mode needs no key: `wsnap host add snap.example.com --no-key`.

API keys are never taken as command-line arguments, which other users can see in the process
list. They are stored in a file only you can read; see [configuration](configuration.md).

## Check it works

```
$ wsnap status
One host configured:
snap.example.com   online
```

## Take a screenshot

```
$ wsnap capture https://example.com/
Screenshot saved as wsnap-example.com-20261202-150419.png 895 KB

$ wsnap capture https://example.com/ --viewport iphone-11 --format webp -o phone.webp
Screenshot saved as phone.webp 211 KB
```

`wsnap viewports` lists the presets the server offers. [The command reference](cli.md) covers
every option.

## Check how a page will look when shared

```
$ wsnap share-preview https://example.com/ --platform facebook,whatsapp
```

reports the card each platform would show and anything wrong with the page's tags or image.

## More than one host

Add more hosts and `wsnap` tries them in the order they were added, moving on when one is
down, busy or rate limited. A failure that would happen on every host, such as the target
site being down, is reported at once instead.

```sh
wsnap host add snap2.example.com
wsnap host list
```
