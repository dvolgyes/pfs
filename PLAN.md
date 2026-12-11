# send-file: peer-to-peer file transfer — handover plan

Status: plan for a new project, written 2026-12-10 from the opentrick code base and a survey of existing tools (section "Prior art and references").
All paths are relative to `~/`.
`OT` means `workspace/opentrick`.
Line numbers refer to opentrick commit `33f677a`.

## Goal

A TypeScript package gives two commands and one static web page.
Two parties who share a random room ID get a direct WebRTC connection, and one party sends a file to the other.
The project has no server of its own.

```text
send-file PATH... [--room ID] [--ssh]
> Room ID for the receiver: {ID}    Web: https://dvolgyes.github.io/send-file/#{ID}
receive-file ID [-o FOLDER] [--ssh]
> {ID}: X wants to send you N files (Y GB). No ssh fingerprint | ssh fingerprint: accepted
```

Acceptance:

- CLI to CLI, CLI to web, web to CLI and web to web transfers complete, and the received bytes equal the sent bytes.
- Memory use does not grow with the file size on either side.
- The CLI sends one file as raw bytes, and several files or directories as one uncompressed tar stream.
- The web page sends one file.
- A receiver always stores exactly one file and never extracts a tar.
- A tar with an absolute path, a `..` segment or a link entry is refused on the sending side and on the receiving side.

Non-goals for version 1: resume after a connection loss, TURN, compression, more than one receiver, extraction.

## Technique to reuse from opentrick

Read `OT/docs/adr/0004-p2p-table-elected-host.md` (sections "Link and identity" and "Transport") first.

| Need | Source | Use in send-file |
| -- | -- | -- |
| Discovery over three kinds of public relay in one Trystero strategy, so a pair gets one connection | `OT/src/p2p/signaling.ts:81` and `:102`, with `torrent.ts`, `nostr.ts`, `mqtt.ts`, `relay-socket.ts`, `topic-mapping.ts` | Copy; keep the MIT notices (`OT/public/licenses/Trystero-NOTICE.txt`) |
| Relay and STUN lists, URL checks, no TURN | `OT/src/p2p/config.ts:13-38`, `OT/src/call/ice.ts` | Copy; keep the env overrides and `none` for tests |
| Secret in the link fragment, room name derived by SHA-256, secret as Trystero password | `OT/src/p2p/link.ts`, `OT/src/p2p/keys.ts` (`deriveTableId`), `OT/src/p2p/mesh.ts:310-317` | Same pattern with the room ID |
| WebRTC in Node | `OT/src/bot/cli.ts:2` and `:138-146` (werift 0.25.1 as `rtcPolyfill`) | Same entry; see spike S1 |
| Named actions with a size limit and a validator before any use | `OT/src/p2p/mesh.ts:219` and `:589`, `OT/src/p2p/wire.ts`, `OT/src/p2p/limits.ts:150-155` | `sf-ctl` (JSON, 8 KiB) and `sf-data` (binary) |
| Rejoin when alone, relay socket replacement, network change | `OT/src/p2p/mesh.ts` (`REJOIN_MS`, `#networkChanged`), `OT/src/p2p/network-watch.ts`, `OT/src/p2p/limits.ts:78-121` | Copy the rejoin and the socket replacement; a two-peer room needs them most |
| Diagnosis when no direct path exists | `OT/src/p2p/stun-probe.ts`, `OT/src/p2p/webrtc-check.ts` | Explain a failed connection to the user |
| Tests without public services | `OT/tests/e2e/relay-hub.ts`, `OT/tests/unit/p2p-signaling.test.ts`, `OT/tests/browser/trystero-pair.ts` | Local tracker, Nostr and MQTT fakes; werift pairs |

Do not copy the host election, the log, sync, outbox, storage, presence, pair rooms (`rendezvous.ts`), the call or the whispers.
A transfer has two peers and no shared state after it ends.

## Design differences

**Room ID.**
The ID is the only secret, as K is in opentrick.
Trystero 0.26 derives the offer encryption key as SHA-256 of `secret:appId:roomId` with no slow key derivation, and the relays see a hash of the room name (`OT/node_modules/@trystero-p2p/core/dist/crypto.mjs`, `genKey` and `deriveRoomNamespace`).
An observer of the relay traffic can therefore test ID guesses offline at hash speed.
Default: 16 bytes from the platform CSPRNG, shown in a typing-friendly encoding with a checksum (for example Crockford base32 in groups).
`--room` accepts only a well-formed ID of full length, never a free word.
The surveyed tools with a short code (magic-wormhole, croc, WebWormhole, Peerline) all use a password-authenticated key exchange and a server that sees failed guesses; this design has neither, so the ID stays long (see Prior art).
Put the ID in the URL fragment, not in the path as the request showed: a path reaches the GitHub Pages logs, and GitHub Pages has no route for unknown paths.

**Protocol (`sf-ctl`).**
`hello {version, role}`, `offer {kind: file|tar, name, bytes, files, sender}`, `accept`, `refuse`, `end {bytes, sha256}`, `done`, `abort {reason}`, `busy`.
The sender serves the first peer that completes `hello` and answers `busy` to any other peer.
The sender exits with success only after `done`.

**Transfer (`sf-data`).**
Trystero collects a whole binary payload in memory before delivery (`action-receiver.mjs`, `new Uint8Array(state.size)`), with 16 KiB frames and a 120 s timeout (`data-limits.mjs`).
One file therefore cannot be one payload.
Send fixed-size chunks in order and wait for each send before the next read, so the data channel buffer bounds the memory.
On a channel of our own, the wait is the `bufferedamountlow` event after `bufferedAmount` passes a limit (Trystero uses a threshold of 65535).
The WebRTC-File-Sharing page in Prior art shows the design to avoid: one message for the whole file and one Blob in memory.
The alternative is a second data channel on the same connection (`mesh.connection(peer)`, `OT/src/p2p/mesh.ts:354`).
It must be `negotiated: true` on both sides, because Trystero owns `ondatachannel` (`peer.mjs:209-211`).
Spike S2 selects one.

**Tar (sender only writes, receiver only checks).**
A small ustar writer of our own needs no dependency: entries of type file (`0`), directory (`5`) and pax header (`x`, only for a long name or a size of 8 GiB or more).
Headers carry no user name, group name, uid or gid.
Entry names come from the walked path segments under the basename of each argument, joined with `/`.
The total size is computed before the offer; a file whose size changes during the read aborts the transfer.
The sender refuses symbolic links and special files with an error that names them.
The receiver runs a streaming checker over the same allowlist while it writes: header checksum, type in `{0, 5, x}`, pax keys in `{path, size}`, each name relative with no empty, `.` or `..` segment and no backslash, NUL or control character, total equal to the offer, and two zero blocks at the end.
Any violation aborts the transfer and deletes the partial file.
The receiver never extracts, so the checker protects the person who later runs `tar -x` on the stored file; the node-tar advisories in Prior art show that link entries and backslashes are the usual escape paths.

**Receive.**
The offered name is untrusted: keep only a basename that passes an allowlist, add `.tar` for a tar, write to `NAME.part` in the output folder, and create the final name exclusively so that no existing file is replaced.
Web: the accept button is the user gesture that `showSaveFilePicker` needs, and the page writes each chunk to the returned handle.
Firefox and Safari do not have `showSaveFilePicker`, so a fallback is part of version 1, and S4 selects it.
The page must not collect the file in a Blob.

**`--ssh` (CLI only).**
Each side signs a transcript with its SSH key through `ssh-keygen -Y sign` (SSHSIG, namespace `send-file`), and the other side verifies it with `ssh-keygen -Y verify`.
The transcript holds the protocol label, the role, the room name hash, a fresh nonce of the verifier and both DTLS certificate fingerprints from the two session descriptions, so a proof cannot be relayed to another connection.
Both commands take the transcript on standard input, and `-Y verify` reports through its exit status.
`-Y verify` needs an allowed-signers file and a signer identity.
The accepted keys are therefore stored in `~/.config/send-file/known_peers` in the allowed-signers format, one line per peer with `namespaces="send-file"`: the first contact asks the user, and a later mismatch refuses the transfer.
At the first contact, verify the proof against a temporary allowed-signers file that holds only the presented key, then show the key fingerprint to the user.
At startup, `--ssh` checks that `ssh-keygen` supports `-Y` (OpenSSH 8.1 or newer) and stops with a clear error if it does not.
With `--ssh`, a peer without a valid proof (also every web peer) is refused.
WebWormhole binds its key exchange to the DTLS fingerprints in the same way, and its README states that the design had no security review.
This composition is a cryptographic choice: it needs a specialist review before release, and the implementing agent is not the specialist.

## Security requirements

| Threat | Control and its place | Check that must fail without the control |
| -- | -- | -- |
| Relay or observer guesses the ID | 128-bit CSPRNG ID; format check in the CLI and the page | A short or malformed `--room` value is refused |
| Peer sends a tar with unsafe names | Receiver's streaming checker, before the final file exists | Corpus: absolute path, `..`, link, device, GNU long name, pax `path=/x`, wrong checksum, wrong total |
| Sender leaks paths or follows links out of the tree | Sender's walker builds names from segments and refuses links | Tree with a symlink to `/etc`; argument with `..` |
| Peer picks the save location | Basename allowlist and exclusive create in `-o` | Names `../x`, `/x`, `a\b`, an existing file |
| Peer text controls the terminal or the page | Length limit and printable characters before output; `textContent` in the page | Offer with ANSI escape sequences and with HTML |
| Peer sends more than it announced, or without consent | Receiver counts bytes, accepts data only after the user accepted | Extra chunk; chunk before `accept` |
| Peer is not the expected person (ID leaked) | `--ssh` proof bound to the DTLS fingerprints | Wrong key; a proof replayed over another connection |
| Shell or argument injection through key text | `execFile` with an argument list, key material only in files of mode 0600 | Public key line with shell metacharacters |
| Dependency or release tampering | Exact pins, lockfile, npm provenance; strict `connect-src` on the page | Review at each dependency change |

Accepted by design, to state in the README: peers and relays see IP addresses, anyone who holds the ID can receive, and without TURN some network pairs cannot connect.
Every surveyed tool for transfers over the internet has a relay fallback (transit relay, TURN or HTTP relay), so the missing fallback is the largest functional gap against the prior art.

## Unknowns to test first

- **S1, Node throughput:** send 2 GiB between two werift processes and between werift and Chrome, and record MB/s and peak memory.
  opentrick gives no evidence here, because its bot sends only small messages.
  If werift is too slow, test `node-datachannel` 0.33.7 (native, checked in the registry on 2026-12-10).
  A third candidate is `@roamhq/wrtc`, which `@noisytransfer/cli` uses (see Prior art).
- **S2, chunk path:** compare Trystero binary actions with a negotiated second data channel for speed and bounded memory, on both runtimes.
- **S3, fingerprints:** confirm that werift and the browsers expose `a=fingerprint` of both descriptions on the connection that Trystero returns.
- **S4, browser save:** `showSaveFilePicker` exists in Chrome and Edge from version 86, and not in Firefox or Safari, so the fallback is required.
  It needs HTTPS and a user gesture, which the accept button gives.
  Test two fallbacks that do not hold the file in memory: a service worker that streams a download response (the FilePizza and StreamSaver.js pattern), and the origin private file system with an object URL.
  A service worker can go idle during a long transfer (StreamSaver.js reports 30 s in Firefox), so measure that case.

## Increments

Each increment starts when the one before it passes its check.

1. Spikes S1 to S4.
   Stop and report if no option meets the acceptance list.
2. Core: copied signaling, room ID and `hello`.
   Check: two Node processes meet through the local relay fakes and through the public relays, and a wrong ID does not connect.
3. Single file, CLI to CLI.
   Check: a 2 GiB random file arrives with an equal SHA-256, and a killed sender leaves no final file.
4. Tar writer and checker.
   Check: system `tar -tf` lists the sent tree, every entry of the unsafe corpus is refused, and each writer output passes the checker.
5. Web page, send and receive.
   Check: Playwright runs web to CLI and CLI to web in Chromium and in Firefox, and the page memory stays bounded for a 2 GiB file in both.
6. `--ssh`.
   Check: the wrong-key case, the replayed-proof case, the wrong-namespace case and the web-peer case are refused.
   Release of this flag is blocked until the specialist review.
7. Release: npm package with provenance, GitHub Pages, README with the accepted risks, and a TLA+ model of the offer, accept, abort and done states as the last check.

## Decisions for the owner

- **Run method:** the request says "ran via fo", and this plan assumes `npx`.
- **Package name:** on 2026-12-10 `send-file` is not in the npm registry, and `receive-file` belongs to another publisher.
  Proposal: one package with both commands, started as `npx send-file` and `npx -p send-file receive-file`.
- **ID length:** 128 bits is long to type (26 base32 characters).
  A shorter code is safe only with a password-authenticated key exchange, which is a larger design and needs the same review.
  The public relays also cannot limit guesses as the magic-wormhole mailbox server does.
  sendme shows that users accept a long ticket when they copy and paste it.
- **End-to-end digest:** WebCrypto has no incremental SHA-256, so the page needs a library (`@noble/hashes` 2.5.0 exists, and opentrick already uses `@noble/secp256k1`).
  Proposal: keep the digest.
- **Licence:** opentrick is "all rights reserved", and the copied relay adapters come from MIT code.
- **Throughput floor** for S1.
- **Relay fallback:** TURN stays out in this plan, as in opentrick.
  A TURN server would be the first server of the project and would carry the file bytes (encrypted by DTLS).
  The no-action option keeps the accepted risk above.
- **Build or adopt:** croc (CLI and web client) and WebWormhole already cover most of the goal with servers of their projects.
  This plan assumes that "no server of its own" and one TypeScript code base justify a new tool.

## Prior art and references

Surveyed on 2026-12-10 from README files, registry data and documentation; no tool was installed or run.
No surveyed tool combines all of: no server of its own, a CLI, a browser page, bounded memory and one JavaScript code base.

| Tool | What it does | Use for send-file |
| -- | -- | -- |
| [magic-wormhole](https://magic-wormhole.readthedocs.io/en/latest/attacks.html) | Short code with 16 bits of entropy, SPAKE2, own mailbox server | Reference for the short-code model; a short code needs a PAKE and a server that limits guesses |
| [croc](https://github.com/schollz/croc) | Code phrase with PAKE, public relays of the project, files and folders, resume, web client; MIT | Reference for CLI messages and resume |
| [WebWormhole](https://github.com/saljam/webwormhole) | Go CLI and web client over WebRTC; CPace PAKE protects the session descriptions, which carry the DTLS fingerprints; own signalling and relay server; BSD-3-Clause | Closest design; its fingerprint binding is the idea behind the `--ssh` transcript; its README states that it had no security review |
| [`@noisytransfer/cli`](https://registry.npmjs.org/@noisytransfer%2fcli/latest) | npm CLI `nt`, Node 22 or newer, WebRTC through `@roamhq/wrtc`, pairing codes, `tar-stream`; AGPL-3.0-only | Closest npm tool; do not copy code because of the licence; the repository URL returned 404 |
| [FilePizza](https://github.com/kern/filepizza) | Browser to browser through PeerJS, streaming download through a service worker, several files as one zip, optional password and TURN; BSD-3-Clause | Reference for the S4 fallback |
| [StreamSaver.js](https://github.com/jimmywarting/StreamSaver.js) | Library for the service worker download pattern | Reference for the S4 fallback and its limits |
| [FFL](https://github.com/nuwainfo/ffl) and [ffl-js](https://dev.to/bear0330/bring-webrtc-p2p-file-sharing-to-your-website-with-ffljs-5171) | Native executable; HTTPS link, WebRTC first, then TURN or HTTP relay; the receiver can use a browser, curl or wget; the browser sender runs the executable in WebAssembly (Chrome or Edge 137 or newer) | Different architecture with servers; shows what a relay fallback gives ([comparison](https://dev.to/bear0330/how-ffl-differs-from-cli-file-transfer-tools-like-croc-and-magic-wormhole-i57)) |
| [sendme](https://github.com/n0-computer/sendme) | Rust CLI on iroh (QUIC), hole punching with relay fallback, BLAKE3 verified streaming, resume, long ticket | Reference for a long secret that users accept, and for verified chunks if resume is added later |
| [Peerline](https://github.com/backrunner/peerline) | Rust CLI with an npm launcher, word code with OPAQUE PAKE, TURN by default, archive "with safe relative paths", resume | Reference for the folder rule |
| [WebRTC-File-Sharing](https://github.com/Fulldroper/WebRTC-File-Sharing) | Static page with PeerJS; whole file in one message and one in-memory Blob; no consent step and no integrity check; share in the fragment as `#HOSTID:filename` | Shows the minimal design and the failures that the acceptance list excludes |

Primary documents for the open details:

- [PROTOCOL.sshsig](https://raw.githubusercontent.com/openssh/openssh-portable/master/PROTOCOL.sshsig): the signed data is the preamble `SSHSIG`, the namespace, a reserved field, the hash algorithm and the hash of the message, and the namespace must not be empty.
- [ssh-keygen(1)](https://man.openbsd.org/ssh-keygen): `-Y sign -f key_file -n namespace` reads the message from standard input, and `-Y verify -f allowed_signers_file -I signer_identity -n namespace -s signature_file` reads the message from standard input and reports through the exit status.
  `-Y verify` needs an allowed-signers file, so store `known_peers` in that format with `namespaces="send-file"` on each line.
  The signature feature first appeared in [OpenSSH 8.1](https://www.openssh.org/txt/release-8.1) (2019-10-09), and that release calls it experimental.
- [showSaveFilePicker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker) and its [support table](https://caniuse.com/mdn-api_window_showsavefilepicker).
- [bufferedAmountLowThreshold](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/bufferedAmountLowThreshold): the flow-control pattern for the chunk loop.
- node-tar advisories CVE-2021-37701 (backslash as separator) and CVE-2021-37712 (name collisions through Unicode normalization) show why the checker refuses link entries and backslashes; read them in the GitHub advisory database before the corpus of increment 4 is written.

## Evidence limits

Read in opentrick: ADRs 0004, 0009 and 0010, `signaling.ts`, `config.ts`, `ice.ts`, `keys.ts`, `link.ts`, `trystero.ts`, `limits.ts`, parts of `mesh.ts` and `bot/cli.ts`, and Trystero's `crypto.mjs`, `data-limits.mjs`, `action-receiver.mjs` and two lines of `peer.mjs`.
Not run: no spike, no transfer and no test.
Read at the primary source on 2026-12-10: the `ssh-keygen -Y` options, PROTOCOL.sshsig and the OpenSSH 8.1 release note.
Read only in a search summary: the browser list for `showSaveFilePicker` (caniuse) and the node-tar advisories.
The Prior art table comes from README files and registry data; licences, features and security claims of those tools are not verified beyond that.
From memory and not verified: the pax and ustar field limits.
