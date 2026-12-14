# Command reference

```
wsnap [options] <command> [arguments] [options]
```

Options may come before or after the command: `wsnap -o a.png capture URL` and
`wsnap capture URL -o a.png` are the same. Each command accepts the options listed for it plus
the options for every command; any other option is an error, so a typo fails loudly rather
than being ignored.

## Options for every command

| Option | Meaning |
|---|---|
| `--json` | Write one JSON object to stdout instead of text. See [JSON output](json-output.md) |
| `-q`, `--quiet` | Print nothing on success. Errors are still written |
| `-h`, `--help` | Show the command's usage |
| `--connect-timeout <ms>` | How long to wait for a connection to each host. Default 5000 |
| `--timeout <ms>` | How long to wait for each host's whole response. Default 90000 |

Text goes to stdout on success and to stderr on failure. With `--json`, the JSON object always
goes to stdout, success or failure.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Usage or local error: bad arguments, no hosts configured, unknown `--host`, the config file is unreadable, the output file can't be written |
| `2` | Target failed: the server reached out, and the site returned an error, couldn't be reached, or timed out. Also a share report too large to read |
| `3` | Refused by the server: invalid parameters, or a URL its policy blocks |
| `4` | No working host: every host was unreachable, unhealthy, busy, rate limited or rejected the key |
| `130` | Interrupted by Ctrl-C. Any partial output file is deleted first |
| `141` | stdout was closed by its reader (`wsnap ... \| head`) |

These codes are stable and will not be renumbered.

## Commands

### capture

```
wsnap capture <url> [-o <file> | -o -] [--viewport <slug> | --width <px> (--height <px> | --full)] [--full] [--format png|jpeg|webp] [--quality 1-100] [--wait load|networkidle] [--delay <ms>] [--color-scheme light|dark] [--host <host>]
```

Takes a screenshot of `<url>`, which must start `http://` or `https://`.

| Option | Meaning |
|---|---|
| `-o`, `--output <file>` | Where to save the image. Replaces an existing file |
| `-o -` | Write the image to stdout. Refused when stdout is a terminal, and with `--json` |
| `--viewport <slug>` | A preset from `wsnap viewports`. The server's default is `desktop` |
| `--width <px>`, `--height <px>` | The browser window size, instead of a preset |
| `--full` | Capture the whole page, not just the window. Works with a preset or with `--width` |
| `--format png\|jpeg\|webp` | The image format. The server's default is usually `png` |
| `--quality 1-100` | Compression quality for `jpeg` and `webp` |
| `--wait load\|networkidle` | Capture after the load event (default), or once the network is quiet |
| `--delay <ms>` | Wait this much longer before capturing, up to the server's limit |
| `--color-scheme light\|dark` | The mode the page is told the visitor prefers. Needs websnapper 1.1.0 |
| `--host <host>` | Use only this configured host |

Give `--viewport`, or `--width` with `--height`, or `--width` with `--full`. `wsnap` refuses
other combinations, and `--quality` with `--format png`, before sending anything: the server
would refuse them, and refused requests count towards a temporary ban.

`--color-scheme` sets the browser's `prefers-color-scheme`, so a site with no dark styles looks
the same either way. Left out, pages get their light styles. A server older than websnapper
1.1.0 refuses the option (exit 3), and the next host is not tried.

Without `--output`, the file is saved in the current directory as
`wsnap-<site>-<YYYYMMDD>-<HHMMSS>.<ext>`, with the extension taken from the image type. An
existing file is never replaced: the name gets `-2`, `-3` and so on.

The image is written to a temporary file in the same directory, `wsnap-<random>.part`, and
renamed when it is complete, so a failed or interrupted capture never leaves a partial file
behind. The temporary file is always new: an existing file of that name is never touched. A new
file gets your system's usual permissions; one that is replaced keeps the permissions it had.

Hosts are tried in the order they were added. `wsnap` moves on to the next host when one is
unreachable, unhealthy, busy, rate limited, rejects the key, sends an empty image, or cuts the
image off part way. It stops at once when the target fails (exit 2) or the server refuses the
request (exit 3): the same thing would happen on every host. With `-o -`, an image cut off after part of it reached
stdout is not retried.

```
$ wsnap capture https://example.com/missing
Target failed: Target returned 404 Not Found. (via snap.example.com)

$ wsnap capture https://example.com/
No working websnapper host:
  snap.example.com    busy (retry after 5 s)
  snap2.example.com   unreachable (ECONNREFUSED)
```

### share-preview

```
wsnap share-preview <url> [--platform <id>[,<id>...]] [--ua <crawler>] [--host <host>]
```

Checks a page's OpenGraph and Twitter Card tags and its share image, and reports what Facebook,
WhatsApp and X would show when someone shares it. Needs websnapper 1.1.0 or later.

| Option | Meaning |
|---|---|
| `--platform <id>[,<id>...]` | Judge only these platforms: `facebook`, `whatsapp`, `x`, and any the server adds later. Default: all of them |
| `--ua <crawler>` | Fetch the page as `facebookexternalhit`, `twitterbot`, `linkedinbot`, `slackbot` or `whatsapp`, for a site that answers crawlers differently. Default `websnapper` |
| `--host <host>` | Use only this configured host |

```
$ wsnap share-preview https://example.com/blog/new-post/ --platform facebook,whatsapp
Share preview of https://example.com/blog/new-post/ (via snap.example.com):
  Facebook   large   6.9% of the height cropped
  WhatsApp   large
Errors and warnings:
  warning   WhatsApp suggests at most 80 characters; this has 132.
  warning   Facebook: 6.9% of the height is cropped.
Previews well: yes
```

A page previews well when every platform asked about shows the `large` card and there are no
errors. Warnings are often fine: many good descriptions run past the 80 characters WhatsApp
suggests.

The heading shows `?…` in place of a query string, which may hold a secret such as a preview
token.

**Exit 0 means the check ran, not that the page previews well.** Scripts should read
`previewsWell` from [`--json`](json-output.md#share-preview). With `--quiet`, nothing is printed
whatever the verdict. The exit code is 2 when the page itself can't be fetched.

- The page must be public. A draft or a page behind a login can't be checked, and the platforms
  couldn't read it either
- The report describes the page now. Facebook and WhatsApp may still show an older preview they
  cached; Facebook's is refreshed with its Sharing Debugger
- A platform the report doesn't cover is an error (exit 1) that names the ones it does

Hosts are tried in order as for `capture`. One running an older websnapper doesn't have this
check, so the next is tried.

### status

```
wsnap status [--host <host>]
```

Checks every host at once and shows each one's state. A host is `online` when its `/health`
answers ok and it accepts the key. Exit 0 if at least one host is online, otherwise 4.

```
$ wsnap status
2 hosts configured:
snap.example.com    online
snap2.example.com   bad key
```

| State | Meaning |
|---|---|
| `online` | Ready, and the key works |
| `bad key` | The server rejected the key. Add the host again with the right one |
| `busy` | The server is starting up, or every browser slot is in use |
| `rate limited` | Too many requests from this address, or a temporary ban |
| `unreachable` | No connection, or no complete response in time |
| `unhealthy` | Something answered, but not websnapper: a proxy whose backend is down, the wrong URL or path prefix, another server |

### test

```
wsnap test
```

A quiet check for scripts: prints `OK: <host>` and exits 0 as soon as any host is online,
`No working host` with exit 4 if none is. With no hosts configured it says so and exits 1.

### viewports

```
wsnap viewports [--host <host>]
```

Lists the viewport presets of the first working host: slug, label and size.

### host add

```
wsnap host add <host> [--key-stdin | --no-key] [--allow-insecure-key] [--no-verify]
```

Adds a host, or replaces the key of one already configured, keeping its place in the order.

| Option | Meaning |
|---|---|
| `--key-stdin` | Read the key from stdin instead of prompting. Empty stdin means no key |
| `--no-key` | The host is in open mode and needs no key |
| `--allow-insecure-key` | Send the key to a plain `http://` host anyway |
| `--no-verify` | Save without checking the host and key with the server |

A key is never sent over plain `http://` without `--allow-insecure-key`, because anyone on
the network path could read it. `http://localhost`, `http://127.x.x.x` and `http://[::1]` are
exempt: that traffic never leaves the machine. The choice is stored with the host.

Without either key option, `wsnap` prompts for the key without echoing it, and needs a
terminal to do so; with no terminal it stops with exit 1 rather than waiting.

The key is checked against the host before saving. If the host rejects it, can't be reached,
or isn't working, nothing is saved and the exit code is 4. `--no-verify` skips the check.

### host list

```
wsnap host list
```

Lists hosts in the order they are tried. Keys are shown masked (`wsk_…a1b2`), never whole.

### host remove

```
wsnap host remove <host>
```

Removes a host.

### help, version

`wsnap help [command]` shows the command list or one command's usage. `wsnap version` prints
the version.

## Naming a host

`host remove` and `--host` take a configured host's full URL, or just its name when only one
configured host has that name: `snap.example.com`, or `192.0.2.10:8080`.
