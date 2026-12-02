# Getting started

`wsnap` talks to one or more [websnapper](https://github.com/headwalluk/websnapper) servers.
You need the address of at least one server and, unless it runs in open mode, an API key for
it. The server's operator creates keys.

## Install

Needs Node 22 or later. `wsnap` has no runtime dependencies.

```sh
git clone https://github.com/headwalluk/websnapper-cli.git
cd websnapper-cli
npm ci && npm run build
sudo ln -s "$PWD/bin/wsnap" /usr/local/bin/wsnap
wsnap version
```

`bin/wsnap` runs the compiled code in `dist/`, and works through the symlink. To update, pull
and run `npm ci && npm run build` again; the symlink stays as it is.

## Add a host

```sh
wsnap host add snap.example.com
```

`wsnap` asks for the API key without showing it, checks it against the server, and saves the
host only if the server accepts it. A bare name means `https://`; give a full URL for anything
else (`http://192.0.2.10:8080`, or a path prefix such as `https://example.com/snap`).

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

## More than one host

Add more hosts and `wsnap` tries them in the order they were added, moving on when one is
down, busy or rate limited. A failure that would happen on every host, such as the target
site being down, is reported at once instead.

```sh
wsnap host add snap2.example.com
wsnap host list
```
