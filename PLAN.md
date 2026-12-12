# peer-file-send: plan

## Context

Status: approved by the owner on 2026-12-11.
This plan replaces the handover plan of 2026-12-10, which git commit `7e62a8c` holds in full.

The tool is a serverless peer-to-peer file transfer: two parties share a random room ID, get a direct WebRTC connection through Trystero, and one sends a file to the other.
The first plan was written against Trystero 0.26 and the opentrick code base (`~/workspace/opentrick`, `OT` below).
The owner asked for a refinement, for the latest Trystero (pinned), and for as few dependencies as possible.
This file records the owner's decisions, the evidence that changed the first plan, and the resulting increments.
The sections "Tar and receive rules" and "Prior art and references" hold text that is verbatim from the first plan.

## Owner decisions (2026-12-11)

| Topic | Decision |
| -- | -- |
| Scope of version 1 | CLI and web page, all four directions |
| `--ssh` identity proof | Dropped; spike S3 (fingerprints) is dropped with it |
| Room ID | Random ID of 64 or 128 bits (default 128; 96 bits removed 2026-12-12), or a phrase of 4 or more BIP39 words that gives a 128-bit ID; at least about 64 bits of search work, where the slow room-name derivation counts; link and QR code with the ID in the URL fragment (2026-12-11, ADR 0002) |
| No direct path | No TURN; the tool explains the failure |
| Signaling | One Trystero strategy over trackers, Nostr and MQTT, ported to 0.27, with `mqtt` as a dependency |
| Node WebRTC | `@webrtc-node/webrtc` (libdatachannel, MPL-2.0) is the target CLI backend, behind a backend interface; werift stays the reference and fallback until the benchmark result is recorded (2026-12-11) |
| Integrity | Byte count and the chained native digest, always on; a finished transfer shows "Hash verified" (2026-12-12, ADR 0003) |
| Dev tools | `typescript`, `@playwright/test`, `@biomejs/biome`; Node's test runner; no Vite, no vitest |
| Name and run | npm package `peer-file-send`, one binary with subcommands, started with `npx` |
| Licence | MIT |
| Lost connection | The peers find each other again, agree on the stored byte count, and continue from there (2026-12-11) |

```text
npx peer-file-send send PATH... [--bits 64|128 | --words N] [--message TEXT]
npx peer-file-send receive CODE|LINK|"WORDS" [-o DIR] [--yes --max-bytes N]
Web: https://dvolgyes.github.io/pfs/#ID
```

`send` writes the room ID and the link to stdout, and `receive` writes the stored path to stdout.
Progress, prompts and diagnostics go to stderr.

Consequences of "no extra dependencies" that change earlier answers:

- The QR code was first dropped, because it needs a library; the owner then required it (2026-12-11).
  The encoder is Nayuki's `qrcodegen.ts` and the word list is the BIP39 English list, both vendored with pinned hashes by `scripts/vendor.sh`; the page scanner uses `barcode-detector` with a self-hosted `zxing-wasm` file where the browser has no native `BarcodeDetector`.
- `@noble/hashes`, node-datachannel and `@roamhq/wrtc` are not used.
- Type packages (`@types/node`, `@types/ws`) and the test relay hub's `ws` and `mqtt-packet` are dev-only additions; `ws`, `mqtt-packet` and `@types/ws` are already in the tree through `mqtt`.

## Evidence that changed the first plan

Sources: `OT` at commit `33f677a`, the npm registry, and the Trystero 0.27.0 packages on unpkg, read on 2026-12-11.
Nothing was run except `node -e` on the local Node 22.22.1.

1. **Trystero 0.27.0 is a rewrite** (2026-11-11, `engines.node >= 22`, wire protocol incompatible with 0.26).
   `joinRoom(config, roomId)` takes two arguments, `makeAction` returns an object, `room.getSelf()` replaces `selfId`, and listeners return an unsubscribe function.
2. **The OT adapters cannot be copied.**
   They use core exports and adapter hooks that 0.27 removed (`selfId`, `sha1`, `hashWith`, `deactivate`, `manualReconnection`).
   The stock 0.27 packages export only `joinRoom`, so a three-kind strategy needs copied adapter source.
   Upstream Nostr and MQTT now build on `createTopicStrategy` (`nostr/index.mjs:243`, `mqtt/index.mjs:146`).
3. **OT's `bound()` wrapper breaks on 0.27.**
   The relay lease is released by the exact promise that `relayManager.lease()` returned, and the boot-failure marker sits on that promise (`relay-manager.mjs`, `strategy.mjs`).
   A `.then()` wrapper returns another promise; the predicted effects are open sockets after `leave()` and lost boot-failure detection.
4. **Signalling encryption is stronger in 0.27** (PBKDF2-SHA256 with 600,000 iterations, signed handshake bound to the DTLS fingerprints).
   The relay topic is a fast hash of `appId` and `roomId` without the password, so the ID still carries the security, and the room name must come from a slow derivation of the ID (ADR 0002).
5. **Trystero defaults are unsafe for this tool.**
   `maxReceiveBytes` defaults to 256 MiB collected in memory for any action (`action-wire.mjs:20`), and the browser identity defaults to a stored one, which gives a stable `userId` across transfers (`identity.mjs:378`).
6. **A payload is still collected in memory**, with a 120 s idle timeout and a 10 s drain timeout.
   `send()` resolves when the last frame is handed to the channel, not when the peer has it.
7. **The first plan bounds only the sender's memory.**
   A data channel delivers messages regardless of how fast the receiver stores them, so a slow sink needs an acknowledgement window.
8. **No runtime ships WebRTC outside the browser.**
   `typeof RTCPeerConnection` is `undefined` on Node 22.22.1, the Node globals documentation does not list it, and the Trystero docs name werift for Node, Bun and Deno.
   node-datachannel's polyfill differs from the standard in ways that Trystero's initiator depends on (`polyfill/RTCPeerConnection.mjs`), so it is not a drop-in alternative.
9. **OT has no reusable Node test path.**
   `OT/tests/e2e/relay-hub.ts` routes sockets through Playwright, and no OT test connects two werift peers.
10. **Versions:** `@trystero-p2p/core` 0.27.0, werift 0.29.3 (OT pins 0.25.1), `mqtt` 5.17.0.
    `peer-file-send` is free in the npm registry.

## Design

**Dependencies.**
Runtime: `@trystero-p2p/core` 0.27.0, `@noble/secp256k1` and `mqtt` (both required by the copied adapters), and `werift` (loaded only by the CLI).
The `trystero` package is only a re-export of the Nostr strategy, so the composite replaces it.
Every version is exact, `save-exact=true` is set in `.npmrc`, and each package's identity and latest version is confirmed in the registry when it is added.

**Build without a bundler.**
`tsc` compiles `src/` to ES modules for the CLI and for the page.
A copy step places the ESM builds of core, `@noble/secp256k1` and `mqtt` under `dist/web/vendor/`, and the page resolves them through a native import map.
Unit tests run with `node --test` on the compiled output.
Spike S5 confirms this path.

**Signaling port.**
Start from the 0.27.0 sources of `@trystero-p2p/torrent`, `nostr` and `mqtt` (MIT, notices kept as in `OT/public/licenses/`), not from the OT 0.26 copies.
One `createStrategy` call merges the three client sets in `init`, as `OT/src/p2p/signaling.ts:81-102` does.
`init` returns the leased promises themselves, and a side table from client to adapter routes the calls.
Apply an OT fix again only after a check shows that 0.27 upstream lacks it: three offers per announce, the `stopped` announce on leave, tolerance of malformed relay messages, socket replacement.
Reuse, with their `limits.ts` constants inlined: `OT/src/p2p/config.ts` and `OT/src/call/ice.ts` (relay and STUN lists, URL checks, `none`), `network-watch.ts`, `stun-probe.ts`, `webrtc-check.ts`, `relay-check.ts`.
The rejoin logic sits inside `OT/src/p2p/mesh.ts:515-546` and `:772-817` and must be extracted; 0.27 `setRelayConnectivity()` replaces manual reconnection.
Room config sets `maxReceiveBytes` to the control limit, the identity option to no persistence, and `maxUsers` if S0 shows that it suits a two-peer room.

**Layout** (dependencies point toward `core`, which imports neither the DOM nor `node:` modules):

```text
src/core/   id.ts  protocol.ts  transfer.ts  digest.ts  tar-write.ts  tar-check.ts  name.ts  text.ts
src/p2p/    signaling.ts  torrent.ts  nostr.ts  mqtt.ts  relay-socket.ts  topic-mapping.ts
            config.ts  ice.ts  session.ts  diagnose.ts
src/cli/    main.ts  send.ts  receive.ts  walk.ts  sink.ts  term.ts
src/web/    main.ts  ui.ts  save.ts  sw.ts        index.html
tests/      unit/  e2e/ (Node pairs)  browser/ (Playwright)  relay-hub/
```

`transfer.ts` works on three injected interfaces: a channel pair (control and data), a byte source, and a byte sink.
Other tooling follows OT: npm with a lockfile, strict `tsconfig`, Biome, and the same pre-commit hooks including the `innerHTML` block.

**Room ID.**
8, 12 or 16 bytes from the platform CSPRNG, shown as Crockford base32 in groups with check bits; or a phrase of 4 or more BIP39 words, which PBKDF2-SHA256 turns into a 128-bit ID.
Room name: the first 22 base64url characters of PBKDF2-SHA256 over the ID bytes with 600,000 iterations and the size in the salt.
ADR 0002 holds the formats, the derivations and the search-work table.
Trystero password: the canonical ID string.
`appId`: `github.com/dvolgyes/peer-file-send`.
The page reads the fragment and then removes it from the address bar with `history.replaceState`.

**Control protocol** (Trystero action `sf-ctl`, JSON, 8 KiB limit in the `onReceive` gate, validator before any use):
`hello {version, role}`, `offer {kind: file|tar, name, bytes, files, digest, message?}`, `accept`, `refuse`, `ack {bytes}`, `done`, `abort {reason}`, `busy`.
The sender serves the first peer that completes `hello` with the role `receiver` and answers `busy` to any other.
Two peers with the same role abort with a message that names the conflict.
`--message` (on the page: an optional field) has no default, so the tool does not disclose the OS user name.
The message is free text of at most 200 UTF-16 code units, such as the sender's name or a remark; the receiver shows it only when it is present, marked as not verified (owner decision, 2026-12-12).
`receive --yes` skips the prompt and is accepted only together with `--max-bytes`.

**Data path and flow control.**
Chunks go in order over the path that S2 selects.
The expected result is an own data channel on `room.getPeers()[peerId].connection`, created with `negotiated: true` and the same fixed `id` (2 or more) on both sides, because Trystero closes its own channel when an in-band channel appears (`peer.mjs`).
`end {bytes, digest?}` travels as the last message on the data channel, so it cannot overtake a chunk.
Sender: wait for `bufferedamountlow` before the next read, and keep at most one window (start value 8 MiB) of bytes without an `ack`.
Receiver: send `ack` after the sink has stored the bytes, or after the stream has pulled them for a stream sink.
Receiver: abort on a chunk before `accept`, a chunk over the size limit, bytes over the offer, or a window violation.
The sender exits with success only after `done`.
After `done`, only the sender closes the connection; the receiver closes only at its own deadline.

**Resume after a lost connection.**
`offer` carries a `transfer` value: 16 random bytes from the platform CSPRNG.
Only the served receiver gets the offer, so only that receiver knows the value.
When the connection closes before `done`, neither side discards its state: the sender keeps the source, the receiver keeps the `.part` file and its stored byte count.
Both sides stay in the room, or join it again, for a resume period (default 5 minutes, then the transfer fails as before).
When the peers meet again, the receiver sends `resume {transfer, bytes}`, where `bytes` is the count that the sink has stored.
The sender accepts it only when `transfer` matches, `bytes` is not more than the bytes it has sent, and the source has the same size and modification time as at the offer; otherwise it sends `abort` with the reason.
On acceptance, the receiver cuts its file to `bytes`, the sender continues from `bytes`, and the window starts again from that point.
Any other peer gets `busy`, as before.
On a resume, both sides compute the chain again from their stored bytes, so the chain is defined over fixed 64 KiB blocks of the content, not over messages.
The page can resume only on a save path that can reopen its file (File System Access or the origin-private file system); a service-worker download stream cannot continue, so there the page reports the failure.

**Integrity.**
The receiver compares the stored byte count with the offer; DTLS gives the transport integrity.
Always on since 2026-12-12 (ADR 0003): both sides compute `R0 = SHA-256("peer-file-send|chain|v1")` and `Ri = SHA-256(R(i-1) || chunk i)` with native `crypto.subtle`, and the receiver compares the last value with `end.digest`.
The chained value detects faults in our own chunk and sink code.
It is not a security control and it does not equal `sha256sum` of the file.

**Tar, receive rules, web save.**
The section "Tar and receive rules" below gives the rules, for the CLI receiver and the web receiver alike.
The pax and ustar field limits there come from memory, so read the POSIX pax specification before the writer is written.
On the page, a failed check aborts the writable or errors the stream, and removes any origin-private copy, so that no complete-looking file remains.
In Playwright, `showSaveFilePicker` is replaced by an init script that returns an origin-private file handle, so the test runs the real `createWritable` path without a native dialog.

## Tar and receive rules

The two paragraphs below are verbatim from the first plan.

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

## Security

Signals: untrusted peer and relay input, parsing (tar, JSON, relay messages), file system writes, a secret (room ID), cryptography, external exposure, supply chain.

| Boundary | Threat | Control and its place | Check that fails without the control |
| -- | -- | -- | -- |
| Relay to peer | Observer guesses the ID offline from the topic | CSPRNG ID of at least 64 bits or at least 4 list words; slow PBKDF2 room name with the size in the salt; format and check-bit check in CLI and page | A 32-bit code, a wrong check, a word outside the list and a 3-word phrase are refused; a 64-bit ID and the same bytes with zero padding get different rooms |
| Relay to peer | Malformed or hostile relay message | Adapter validation; Trystero authenticated decryption | Hub injects malformed tracker, Nostr and MQTT messages; the pair still connects |
| Peer to receiver | Tar with unsafe names | Streaming checker before the final file exists (core, both runtimes) | Corpus on CLI and page: absolute path, `..`, link, device, GNU long name, pax `path=/x`, wrong checksum, wrong total |
| Sender's disk | Path leak, link followed out of the tree | Walker builds names from segments, refuses links and special files | Tree with a symlink to `/etc`; argument with `..` |
| Peer to receiver | Peer picks the save location | Basename allowlist, `.part` file, exclusive create in `-o` | `../x`, `/x`, `a\b`, an existing file |
| Peer to user | Text controls the terminal or page | Length limit and printable characters; `textContent` only | Offer with ANSI escapes and with HTML |
| Peer to receiver | Data without consent, too much data | Receiver state machine, byte count, `--max-bytes` with `--yes` | Chunk before `accept`; extra chunk; `--yes` without `--max-bytes`; offer over the cap |
| Peer to either side | Memory exhaustion | Window and chunk size limit on the data path; `maxReceiveBytes` at the control limit | Throttled sink with a sender that ignores the window; 1 MiB action payload is refused |
| Peer to sender | Another peer takes over a resume, or a resume reads past the sent data | `transfer` value known only to the served receiver; sender checks `bytes` against its sent count and the source against the offer | Resume with a wrong `transfer`, with `bytes` above the sent count, and after the source file changed |
| Peer to sender | Third peer joins | First valid `hello` wins, `busy` to others | Second receiver gets `busy` and no bytes |
| Browser | ID leak, tracking, page injection, framing | Fragment removed after read; no stored identity; CSP meta with `script-src 'self'` plus the import map hash and a relay `connect-src` list; refusal to run inside a frame | No fragment after load; two visits show different `userId`; inline script is blocked; framed page shows no accept button |
| Browser | Shared origin `dvolgyes.github.io` | Service worker scope `/pfs/`, network first, only the page's own files in its own cache, no transfer data; origin-private copies deleted after save | Storage is empty after a completed and after an aborted transfer; the page works under `/pfs/` and offline |
| Supply chain | Tampered dependency or release | Exact pins, lockfile, `npm ci`, registry identity check, npm provenance at release | Review at each dependency change |

Accepted by the owner, to state in the README: peers and relays see IP addresses, anyone who holds the ID can receive, the sender is not authenticated, some network pairs cannot connect without TURN, and Safari is not tested.

**Release without a security review (owner: dvolgyes, decided 2026-12-12).**
The ID lengths and the 64-bit floor, the PBKDF2 room-name and phrase derivations, the use of the ID as the Trystero password and the chained digest are cryptographic choices.
The owner's rules require a specialist review for them, and the implementing agent is not the specialist.
Publication to npm or GitHub Pages needed one of: a specialist review, or the owner's written decision to publish with a "no security review" statement in the README.
On 2026-12-12 the owner decided to publish with no security review, and the README states it.
The owner accepts the residual risk of these choices.

## Unknowns to test first

Spikes lived in `spikes/` and were deleted after their result was recorded in an ADR or in this plan.
The last ones were removed on 2026-12-12; their code stays in the git history.

- **S0, composite on 0.27 (decides the signaling architecture).**
  Prediction: one `createStrategy` strategy over the three 0.27 adapter sources connects two werift processes through the local relay hub, with each kind alone and with all three, and each pair gets exactly one `RTCPeerConnection`.
  Falsified by any of: the adapter API cannot host three client kinds in one `init`; a pair gets more than one connection; a socket stays open or the process does not exit after `leave()`; an unreachable relay set gives no relay failure.
  If falsified: stop and report; the fallback is the stock Nostr strategy against the hub's Nostr server.
  The spike also lists which OT fixes 0.27 upstream already contains and how `maxUsers` behaves.
- **S5, page without a bundler (decides the build).**
  Prediction: the page loads core, `@noble/secp256k1` and `mqtt` through an inline import map under a CSP that allows the map by hash, in Chromium and Firefox.
  If falsified: stop and report; the fallback is one dev-only bundler, which needs the owner's decision.
- **S1 and S2, one matrix on werift (decides the data path).**
  Columns: Trystero inline action (16 KiB, the simplest design and the baseline), Trystero bulk action (1 MiB payloads), own negotiated channel.
  Measure MB/s and peak RSS on loopback, three runs per cell, first with 256 MiB to remove weak cells and then with 2 GiB.
  Measure the selected path again between Node and Chrome, and with the chained digest on and off.
  Also check that the negotiated channel fires no `negotiationneeded` in werift.
  Stop and report the table to the owner; if werift cannot hold bounded memory or a usable speed, the report says so and no other library is tried without a new decision.
- **S4, browser save.**
  Confirm current `showSaveFilePicker` support, then test two fallbacks for Firefox that do not hold the file in memory: a service worker download stream, and the origin private file system with an object URL.
  Measure memory and the service worker idle case for a 2 GiB file, and record what an aborted save leaves behind.

## Increments

Each increment starts when the one before it passes its check, and each ends with `pre-commit run --all`, the e2e suite from increment 3 on, and one commit.
Nothing is pushed or published without a request.

0. **Repository.**
   `git init` and a first commit of the original `PLAN.md`.
   Then the package scaffold, tooling, pre-commit, MIT `LICENSE`, and `PLAN.md` updated to this plan with its "Tar", "Receive" and "Prior art" sections kept verbatim.
   Check: `pre-commit run --all` passes on an empty test suite.
1. **Relay hub, then spikes.**
   A Node relay hub with real WebSocket servers for tracker, Nostr and MQTT (routing logic from `OT/tests/e2e/relay-hub.ts`) serves CLI and browser tests; relay URL checks accept `ws:` only for loopback hosts.
   Check: the hub's own unit tests pass (ported from `OT/tests/unit/relay-hub.test.ts`).
   Then S0 and S5, then S1/S2, then S4.
   Output: ADR 0001 (signaling composite), ADR 0002 (room ID and link), ADR 0003 (data path, werift numbers, digest cost), ADR 0004 (build without a bundler).
   Stop: report to the owner; continue after the owner accepts the werift numbers.
2. **Signaling port and session.**
   The ported adapters with the Trystero licence and notice, `config.ts`, `ice.ts`, `id.ts`, the `hello` message with its validator, and `session.ts` with rejoin.
   Check: two Node processes meet through the hub with each relay kind alone and with all three, a wrong ID does not connect, a silenced socket is replaced, the process exits after `leave()`, and the ported tests of `OT/tests/unit/p2p-{signaling,torrent,mqtt}.test.ts` pass.
   An opt-in smoke test (not in pre-commit) meets through the public relays.
3. **Single file, CLI to CLI.**
   The rest of `protocol.ts`, `transfer.ts`, `digest.ts`, `name.ts`, `text.ts`, CLI source, sink and prompt.
   Check, all mandatory: a unit test with a throttled sink shows that unacknowledged and queued bytes stay within the window; a 256 MiB random file arrives with an equal SHA-256 (computed by the test) and a peak RSS under a fixed cap on both sides, with the digest off and on; a killed sender leaves no final file; a connection closed at a random point, on each side in turn, resumes and the file arrives with an equal SHA-256; a resume with a wrong `transfer`, a count above the sent bytes, or a changed source is refused; the consent, extra-chunk, memory, name and terminal-text rows of the security table fail without their control.
   Opt-in: peak RSS for 2 GiB stays within a fixed margin of the 256 MiB value.
4. **Tar writer and checker.**
   Check: system `tar -tf` lists the sent tree, every corpus entry is refused, every writer output passes the checker, and the symlink tree is refused by the sender.
5. **Web page.**
   Send and receive, save path from S4, share and copy controls, CSP, frame check.
   Check: Playwright runs web to web, web to CLI and CLI to web in Chromium and Firefox with byte equality; the web receiver refuses the tar corpus and a chunk before `accept`; the browser rows of the security table fail without their control.
   Opt-in: the page memory stays bounded for a 2 GiB file in both browsers.
6. **Failure explanation.**
   `diagnose.ts` from `stun-probe.ts` and `webrtc-check.ts`.
   Check: with STUN set to `none` and with all relays unreachable, CLI and page each give the specific cause and the CLI exits non-zero.
7. **Release preparation.**
   README with the accepted risks, GitHub Pages workflow, `npm pack` content check, provenance configuration, and a TLA+ model as the last check.
   The model covers `hello`, `offer`, `accept`, `ack`, `end`, `done`, `abort`, `busy` and `resume`, including `abort` on the control channel racing with chunks on the data channel, and any number of lost connections with resume.
   Its properties include: the stored file is always a prefix of the source, and a transfer that ends as a success on both sides has the complete content.
   The close-order model in `tla/TransferClose.tla` is extended with `resume` in increment 3, before the code, so that its errors appear early.
   Blocked on the security item "Open before release".

## Verification

- Per increment: the check named above, written first as a failing test where it changes behaviour.
- Commands: `npm run test` (type check, compile, `node --test`), `npm run test:e2e` (Node pairs and Playwright against the local relay hub), `npm run test:large` (2 GiB, opt-in).
- Manual: one transfer in each of the four directions through the public relays between two networks, and one attempt with an invalid ID.
- Limits: public relay availability and NAT behaviour are not reproducible in tests; Safari is not tested; the 2 GiB and public-relay checks are opt-in and their last result is recorded in the README.
- Review state: an independent review of an earlier draft returned "approve with changes" with ten findings, and all ten are folded into this version; the later owner decisions (werift only, digest option, minimal tools, no bundler) have not had an independent review.

## Critical files

New: everything under `src/`, `tests/`, `docs/adr/`, plus `package.json`, `.npmrc`, `tsconfig*.json`, `biome.json`, `playwright.config.ts`, `.pre-commit-config.yaml`, `LICENSE`, `README.md`.
Updated: `PLAN.md`.
Read-only sources: `OT/src/p2p/{signaling,config,link,keys,limits,network-watch,stun-probe,webrtc-check,relay-check}.ts`, `OT/src/call/ice.ts`, `OT/src/p2p/mesh.ts` (rejoin parts), `OT/tests/e2e/relay-hub.ts`, `OT/tests/unit/{relay-hub,p2p-signaling,p2p-torrent,p2p-mqtt}.test.ts`, `OT/docs/adr/0004-p2p-table-elected-host.md`, and the 0.27.0 sources of `@trystero-p2p/{core,torrent,nostr,mqtt}`.

## Prior art and references

The table and the list below are verbatim from the first plan.
Their references to `--ssh`, to the name `send-file` and to spike S3 describe parts that this plan dropped or renamed.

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
