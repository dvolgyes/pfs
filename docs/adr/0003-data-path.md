# ADR 0003: File bytes on an own negotiated data channel

Date: 2026-12-11.
Status: proposed; waits for the owner's acceptance of the werift numbers below.

## Context

The file bytes must travel with bounded memory on both sides, also when the receiver stores them slower than the network delivers them.
Three paths were candidates:

- Trystero inline actions: one action call per chunk of at most about 16 KiB (`36 + bytes <= 16384`, `action-wire.mjs`).
- Trystero bulk actions: one action call per 1 MiB payload, which Trystero splits into frames and collects in memory on the receiver.
- An own data channel on the peer connection that Trystero exposes (`room.getPeers()[peerId].connection`), created with `negotiated: true` and the same fixed `id` on both sides.

Facts read from the Trystero 0.27.0 sources:

- `maxReceiveBytes` limits every action payload of a room, so inline chunks need a limit of at least 16 KiB, and bulk payloads need more than the payload size.
- A responder replaces and closes its Trystero channel when the peer opens another in-band channel (`peer.mjs`), so an own channel must be negotiated out of band.
- Trystero's send waits at most 10 s for `bufferedamountlow` (`peer-transport.mjs`) and a bulk transfer has an idle timeout of 120 s (`data-limits.mjs`).

werift 0.29.3 refuses a message larger than 65,536 bytes (`max-message-size exceeded: 262144 > 65536`).

## Decision

File bytes go over an own data channel, `negotiated: true`, `id: 2`, `ordered: true`, `binaryType: "arraybuffer"`.
Chunks are `min(65536, sctp.maxMessageSize)` bytes.
The sender waits for `bufferedamountlow` while more than 1 MiB is queued, and keeps at most 8 MiB without an acknowledgement.
The receiver acknowledges every 1 MiB after the sink has stored it.
`end {bytes, digest?}` is the last message on the same channel.
The receiver answers `done {bytes, complete, digestMatch?}` only after the sink has stored every byte and the check has run.
Close order:

- After `done`, only the sender closes the connection.
- The receiver keeps the connection open until the sender closes it, or until its own deadline ends.
- The sender reports success only after `done` with `complete: true`.
- Each side fails the transfer when it sees no progress for a fixed time, so a lost peer cannot make it wait forever.
  The receiver's deadline after `done` must be longer than the sender's time to act on `done`; a shorter one can drop `done` (see the model).
Trystero actions carry only control messages, so `maxReceiveBytes` stays at the control limit of 8 KiB.

## Evidence (spike S2)

Setup: loopback, local relay hub with all three relay kinds, no ICE servers, Node 22.22.1 with werift 0.29.3, Playwright Chromium build 1259 and Firefox 162.0, one machine with 16 CPUs.
The sender reuses one random chunk; the receiver counts the bytes and does not store them.
Speed is the file size divided by the time from the first chunk to the receiver's confirmation.
Peak memory is `process.resourceUsage().maxRSS` of each Node process; the processes start at about 100 MiB after the imports.
The runners are `spikes/s2/run.mjs` and `spikes/s2/browser.mjs` at the commit that adds this file.

werift to werift, 256 MiB:

| Path | Completed runs | Speed (MiB/s) | Peak RSS, sender | Peak RSS, receiver |
| -- | -- | -- | -- | -- |
| Inline action, 16,000 bytes | 3 of 3 | 12.2 to 13.0 | 203 to 212 MiB | 158 to 163 MiB |
| Bulk action, 1 MiB | 3 of 3 | 11.5 to 12.5 | 186 to 188 MiB | 214 to 223 MiB |
| Own channel, 16 KiB chunks | 8 of 10 (see below) | 11.3 to 13.0 | 222 to 244 MiB | 158 to 165 MiB |
| Own channel, 64 KiB chunks | 7 of 8 (see below) | 11.5 to 12.8 | 228 to 237 MiB | 154 to 162 MiB |
| Own channel, 256 KiB chunks | 0 of 3 | werift refuses the message | | |

werift to werift, 2 GiB, 3 runs per path, all completed with the full byte count:

| Path | Speed (MiB/s) | Peak RSS, sender | Peak RSS, receiver |
| -- | -- | -- | -- |
| Inline action, 16,000 bytes | 9.5 to 12.9 | 226 to 248 MiB | 164 to 168 MiB |
| Bulk action, 1 MiB | 6.3 to 13.4 | 196 to 241 MiB | 211 to 219 MiB |
| Own channel, 64 KiB chunks | 7.1 to 11.1 | 234 to 236 MiB | 168 to 171 MiB |

The 2 GiB runs shared the machine with the browser runs below, so their speeds are lower than with an idle machine; peak memory is not affected by that.
Peak memory at 2 GiB is the same as at 256 MiB within 15 MiB, so memory does not grow with the file size on any path.
Each werift peer used about one CPU core for the whole transfer (CPU time equal to wall time within 10 %), so werift's speed is limited by CPU.

Pairs with a browser, own channel with 64 KiB chunks unless stated, 256 MiB, 3 runs per cell:

| Sender to receiver | Speed (MiB/s) |
| -- | -- |
| Chromium to Chromium, inline action | 16.7 to 20.0 |
| Chromium to Chromium, own channel 16 KiB / 64 KiB | 17.5 to 18.5 / 15.9 to 17.6 |
| Firefox to Firefox, inline action | 17.1 to 18.6 |
| Firefox to Firefox, own channel 16 KiB / 64 KiB | 15.7 to 17.4 / 17.5 to 17.8 |
| Chromium to Firefox / Firefox to Chromium | 20.9 to 24.6 / 22.4 to 23.0 |
| werift to Chromium / Chromium to werift | 9.5 to 10.4 / 10.3 to 11.0 |
| werift to Firefox / Firefox to werift | 9.3 to 9.9 (2 of 3) / 8.3 to 9.2 |

These runs shared the machine with the 2 GiB werift runs.

Cost of the chained digest, own channel with 64 KiB chunks, 256 MiB, 3 runs per cell, nothing else running:

| Pair | Digest off (MiB/s) | Digest on (MiB/s) |
| -- | -- | -- |
| werift to werift | 12.4, 12.8, 12.4 | 12.7, 12.5, 10.8 |
| Chromium to Chromium | 19.6, 18.4, 17.1 | 16.1, 18.0, 19.0 |
| Firefox to Firefox | 18.6, 18.6, 19.0 | 19.7, 19.9, 19.1 |
| werift to Chromium | not run in this series | 12.1, 12.0, 13.4 |

Every run with the digest reported a match.
The difference between off and on is smaller than the spread between runs, so the digest has no measurable cost at these speeds.
With the digest, the werift receiver had at most 896 KiB received but not yet hashed, and the Firefox receiver at most 192 KiB.

No peer connection fired `negotiationneeded` after the own channel was created, in werift, Chromium or Firefox (0 in every completed run).
Trystero kept its own channel: the other peer was still in `room.getPeers()` after each completed transfer.

Failures and their state:

- Own channel, werift to werift, 3 of the first 8 runs hung: the receiver had counted every byte and exited, and the sender never got `done`.
  The spike receiver called `leave()` directly after it sent `done`.
  After the receiver waited for the sender to leave first, 10 of 10 runs completed.
  This supports, but does not prove, that the close dropped `done`.
- werift to Firefox, 1 of 3 runs hung, and neither side reported a result within 240 s.
  The cause is not known.
  The page receiver does not leave the room, so the cause above does not apply.

## Model of the close order

`tla/TransferClose.tla` models chunks with an acknowledgement window, `end`, `done`, the close and the deadlines.
A close by either side or by the network drops every message in flight.
TLC checked the complete state space for N = 3, W = 2 and for N = 6, W = 3 chunks and window:

| Configuration | Result |
| -- | -- |
| `Happy.cfg`: no failures | All properties hold, including that both sides succeed |
| `NetworkFaults.cfg`: network close and failed checks | All properties hold |
| `Faults.cfg`: also deadlines that expire while messages still move | All properties hold |
| `ReceiverCloses.cfg`: the receiver closes directly after `done` | `Consistent` fails: the receiver commits, `done` is dropped, the sender fails |

The properties: the sender succeeds only when the receiver has committed a complete file; the window bounds the bytes in flight; both sides always finish; without failures both sides succeed; without network failure and premature deadlines both sides reach the same verdict; with correct deadlines the receiver never closes while `done` is in flight.
The last configuration is the rule of the first spike, and its counterexample is the hang that the spike showed.

The model was extended with resume on 2026-12-11, before the code.
A close before `done` pauses both sides; the receiver's sink finishes the chunks it holds; the peers meet on a new connection; the receiver sends `resume` with its stored count; the sender refuses a count above its sent count and otherwise continues from the count.
After `done`, a close ends the receiver, so a `done` that the network drops leaves the sender with a failure and the receiver with a committed file.
That case cannot be avoided: some last message can always be lost.

| Configuration | Result |
| -- | -- |
| `NetworkFaults.cfg`, `Faults.cfg`: now up to 2 network closes, each followed by a resume | All properties hold, also that the stored bytes are always a prefix of the source |
| `Resume.cfg`: up to 2 network closes, no corruption, no premature deadline | All properties hold, also that the receiver always commits the complete file |
| `Resume.cfg` with `Reconnect` disabled (a manual control, not in `check.sh`) | `Resumed` fails |
| `BadResume.cfg`: the sender continues from its own sent count | `Prefix` fails |

TLC also checked `Resume.cfg` and `Faults.cfg` with N = 6, W = 3 and 3 network closes, with no error.
`Consistent` now requires that no network close occurred, instead of that the last close was not one, because a resumed transfer can end with a sender close after an earlier network close.

## Consequences

- The CLI speed is about 10 to 13 MiB/s on loopback, limited by werift's CPU use; a 2 GiB file takes about 3 minutes.
  The owner set no speed floor.
- The receiver's memory is bounded by the window, not by the file size, on every runtime tested.
- The data path does not depend on Trystero's action timeouts or on a `maxReceiveBytes` above the control limit.
- The tool owns a second channel, its id, its close order and its message types.
  The model covers `end`, `done` and the close now; increment 7 extends it with `hello`, `offer`, `accept`, `abort` and `busy`.
- The optional digest costs no measurable speed, so the owner may reconsider its default later.
- The hang from werift to Firefox must be reproduced and explained in increment 3, before the e2e suite relies on that pair.

## Alternatives Considered

- **Trystero inline actions.**
  The same speed on werift and the simplest sender, but every chunk passes `maxReceiveBytes`, which then must be at least 16 KiB for every action, and the receiver has no backpressure of its own.
- **Trystero bulk actions.**
  The same speed, but the receiver collects each payload in memory, and a slow sink meets the 10 s drain and 120 s idle timeouts.
- **A larger chunk.**
  werift refuses messages above 64 KiB, and 16 KiB and 64 KiB chunks gave the same speed.

## Amendment: hash for the chained digest (2026-12-11)

Decision of the owner: the chained digest stays SHA-256, and no hash library or wasm module is added.
Two changes make it faster:

- `chain` passes a view of its own buffer to the hash, and no longer allocates a copy for each 64 KiB block.
  This is safe because the calls to `add` and `value` do not overlap; the receiver runs them through one queue.
- The CLI passes `node:crypto` `hash("sha256", …)` to the sender and the receiver; the page keeps `crypto.subtle`.
  A unit test checks that both give the same chain value.

Evidence: a hash-only benchmark with 64 KiB blocks, 5 runs per cell after a warm-up, values as median / best in MiB/s.
The machine (AMD Ryzen 7 4800H, with SHA instructions) ran other jobs at a load average of 14 to 24 on 16 threads, so absolute values vary by up to about 2 times between runs; the ratios below are larger than that.
The runner was a scratch script and is not in the repository.

| Hash | Node 22.22.1 | Chromium 160 | Firefox 162 |
| -- | -- | -- | -- |
| `chain` before, `crypto.subtle` | 444 / 601 | 236 / 283 | 203 / 211 |
| `chain` with a view, `crypto.subtle` | 436 / 492 | 973 / 1025 | 311 / 327 |
| `chain` with a view, `node:crypto` `hash` | 1019 / 1149 | – | – |
| `crypto.subtle` SHA-256, one call at a time | 478 / 493 | 1057 / 1112 | 434 / 451 |
| xxh3-64, Rust wasm with SIMD, input copied in | 6632 / 6655 | 3048 / 5899 | 5505 / 5753 |
| xxh64, Rust wasm | 5226 / 5743 | 4876 / 4956 | 4785 / 5447 |
| xxh32, JavaScript | 3271 / 3583 | 1736 / 2696 | 1196 / 1296 |
| CRC32, JavaScript | 448 / 491 | 252 / 286 | 292 / 305 |

- The slowest chain, about 300 MiB/s in Firefox, is more than 10 times the fastest transfer measured above (about 20 MiB/s).
- In Firefox, 4 parallel `crypto.subtle` calls reach about 1000 MiB/s, but a chain cannot overlap its steps.
- The remaining gap in Firefox between the chain and a plain call (311 against 434) was not explained.
- The speed of a `@webrtc-node/webrtc` transfer with the digest on was not measured.
- Alternatives not taken: xxh3-64 in wasm (10 to 25 times faster, but a Rust build or a vendored binary, and a non-cryptographic value) and the plain JavaScript hashes (no faster than SHA-256 for CRC32, and an own implementation to maintain for xxh32).

## Amendment: digest always on (2026-12-12)

Decision of the owner: every transfer uses the chained digest, in the CLI and in the page, and a finished transfer shows that the hash was verified.
The `--digest` option is removed.

- The sender always sends `offer.digest: true` and `end.digest`.
- The receiver refuses an offer with `digest: false` before it asks the user, with the reason "The sender sent no hash; the file was not accepted."
- The sender reports success only for `done` with `complete: true` and `digestMatch: true`; a `done` without `digestMatch` fails with "The receiver did not check the hash."
- The wire format does not change: `offer.digest` stays a boolean, so an older peer gets a clear refusal and not a parse error.
- The CLI writes "Sent. Hash verified by the receiver." and "Received. Hash verified." to stderr; stdout does not change.

Evidence: the cost table in "Evidence (spike S2)" shows no measurable difference between digest off and on, and the hash amendment above makes the chain at least 10 times faster than the fastest measured transfer.
The value still checks our own chunk and store path; it is not an authenticity proof and it does not equal `sha256sum` of the file.
Alternative not taken: a plain SHA-256 equal to `sha256sum`, which in the page needs an incremental SHA-256 that `crypto.subtle` does not have, so a new dependency or own hash code.
