# peer-file-send

[![CI](https://github.com/dvolgyes/pfs/actions/workflows/ci.yml/badge.svg)](https://github.com/dvolgyes/pfs/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/peer-file-send)](https://www.npmjs.com/package/peer-file-send)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-blue)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Send one file directly from one device to another, between browsers, terminals, or a browser and a terminal.
There is no account, no upload, and no server of our own.

**Use it in the browser: <https://dvolgyes.github.io/pfs/>**

[![xkcd 949: File Transfer](https://imgs.xkcd.com/comics/file_transfer.png)](https://xkcd.com/949/)

*Why this exists: [xkcd 949, “File Transfer”](https://xkcd.com/949/), by Randall Munroe, [CC BY-NC 2.5](https://xkcd.com/license.html).*

## How it works

The sender gets a transfer key, a link and a QR code, and gives one of them to the receiver.
Public relays (BitTorrent trackers, Nostr relays, MQTT brokers) only help the two devices find each other.
The file goes directly between the devices over WebRTC, which encrypts it.
At the end, the receiver compares a hash of the file with the hash from the sender.
One key serves one transfer to one receiver; another copy needs a new key.
For group or long-term sharing, use a cloud drive.

## Command line

Node.js 22 or newer:

```sh
npx peer-file-send send report.pdf      # prints the key and the link
npx peer-file-send receive KEY-OR-LINK  # asks you to accept, then saves the file
npx peer-file-send license              # lists the licences of all dependencies
```

When two devices cannot connect, add `--debug` to `send` or `receive`.
The tool then explains on stderr how the connection goes, or why it fails.
It shows the kinds of addresses that each side found, but not the addresses.
With the default `webrtc-node` backend it cannot tell the network path; `--backend werift` can.

## As a library

Another app can use the same rooms, transfers and page parts.
The package exports these modules, each with types:

| Subpath | Content |
| -- | -- |
| `peer-file-send/core/*.js` | keys, links, the transfer protocol and its value checks (`core/check.js`) |
| `peer-file-send/p2p/*.js` | rooms over the public relays, and the relay configuration |
| `peer-file-send/cli/backend.js` | the WebRTC backends for Node.js |
| `peer-file-send/web/*.js` | page parts: QR drawing and scanning, theme, help, install, progress |
| `peer-file-send/build/web.js` | the page build: import map, CSP, vendored packages, service worker |
| `peer-file-send/build/licenses.js` | the licence inventory from a lock file |
| `peer-file-send/build/serve.js` | a static server on loopback for tests |
| `peer-file-send/testing/*.js` | a local relay hub, the routing of a page into it, and Playwright fixtures |

`build/web.js` with the QR scanner needs `barcode-detector`.
`testing/*.js` needs `ws` and `mqtt-packet`, and the fixtures also need `@playwright/test`.
These are optional peer dependencies: install them in the app that uses those modules.

## Limits

- The two devices and the relays see each other's IP addresses.
- Anyone who has the key can receive the file, and the page cannot check who the sender is.
- Some network pairs cannot connect directly, and there is no TURN relay as a fallback.
- Safari is not tested.
- No security review: no independent specialist has reviewed the code or its cryptographic choices (key sizes, key derivation, the hash check), and none is planned.

## Licence

MIT, see [LICENSE](LICENSE).
The licences of the dependencies are in the help dialog of the page and in `peer-file-send license`.
