# ADR 0001: One Trystero strategy over trackers, Nostr relays and MQTT brokers

Date: 2026-12-11.
Status: accepted for implementation; evidence from spike S0.

## Context

The owner wants signaling through three relay kinds at once, so that the loss of one public relay network does not stop a transfer.
The stock `@trystero-p2p/torrent`, `nostr` and `mqtt` 0.27.0 packages each export only a finished `joinRoom`.
Three separate rooms would give a peer pair up to three WebRTC connections.
The opentrick code base solved this for Trystero 0.26 with one strategy over copied adapters, but 0.27 removed the hooks that those copies use.

Facts read from the 0.27.0 sources:

- `createStrategy` accepts one adapter `{init, subscribe, announce}`, and `init` may return an array of relay clients or promises of clients (`strategy.mjs`).
- A relay lease is released through the exact promise that `relayManager.lease()` returned, and the boot-failure marker is a symbol property of that promise (`relay-manager.mjs`, `strategy.mjs`).
- Nostr and MQTT are written against `createTopicStrategy`, a mapping of about 60 lines onto `createStrategy` (`topic-strategy.mjs`).

## Decision

Copy the 0.27.0 adapter sources of the three packages into `src/p2p/` and change only how each adapter is exported: as an adapter object, not as a `joinRoom`.
Copy the topic mapping of `topic-strategy.mjs` into `src/p2p/topic-mapping.ts` for the Nostr and MQTT adapters.
Build one strategy with `createStrategy` from `@trystero-p2p/core`:

- `init` calls each adapter's `init` with that kind's URLs in `relayConfig.urls` and returns the leased promises unchanged, in one array.
- A `WeakMap` from resolved relay client to adapter is filled by a reaction on each leased promise that is registered inside `init`.
- `subscribe` and `announce` look the adapter up by the client and forward the call.
- `defaultConfig` is `{ trickleIce: false }`, because the tracker protocol carries one complete offer and one answer.

`maxUsers` is not set.
The session layer serves the first valid `hello` and answers `busy` to other peers.

No opentrick 0.26 fix is applied again at this point.

## Evidence (spike S0)

Setup: two Node 22.22.1 processes with werift 0.29.3 as `rtcPolyfill`, no ICE servers, the local relay hub with two relay URLs per kind, three trials per scenario.
The runner is `spikes/s0/run.mjs` at the commit that adds this file.

| Scenario | Connected peer connections per peer | Time to `onPeerJoin` | Hub sockets, peak / after `leave()` | Process exit after `leave()` |
| -- | -- | -- | -- | -- |
| Tracker only | 1 in 3 of 3 trials | 862 ms to 1041 ms | 4 / 0 | Code 0 within 20 ms |
| Nostr only | 1 in 3 of 3 trials | 895 ms to 985 ms | 4 / 0 | Code 0 within 20 ms |
| MQTT only | 1 in 3 of 3 trials | 890 ms to 987 ms | 4 / 0 | Code 0 within 20 ms |
| All three | 1 in 3 of 3 trials | 897 ms to 1094 ms | 12 / 0 | Code 0 within 20 ms |

Each peer saw one `onPeerJoin` and one action message in every trial.
The tracker adapter also constructs peer connections for offers that are never answered: a peer constructed 2 to 5 connections in the tracker scenarios and 1 in the others.

All relay URLs on a closed port: `room.onError` reported `relay-failed` after 131 ms to 180 ms in 3 of 3 trials, and the process exited.

Negative control: `init` returned `.then()` copies of the leased promises, as the 0.26 composite did.
Result in 1 of 1 trial per scenario: every hub socket stayed open after `leave()`, the process did not exit within 5 s, and the unreachable relay set gave no `relay-failed` within 30 s.
This shows that the socket and exit checks detect a lease that is not released.

`maxUsers: 2` with a third peer, 3 trials: the third peer got the error `room-full`, and no `onPeerJoin` reached the first two peers.
The third peer had a connected WebRTC connection to both peers before the rejection.
In 1 of 3 trials one of the first two peers also received a `room-full` error.

State of the opentrick 0.26 fixes in 0.27.0 upstream:

| Fix | 0.27.0 upstream | Basis |
| -- | -- | -- |
| Three offers per announce | Absent (`offersPerAnnounce = 1`) | Source; a pair connected through trackers alone in 3 of 3 trials |
| `stopped` announce on leave | Absent | Source; `leave()` closes the tracker socket (observed) |
| Tolerance of malformed relay messages | Present (`makeSocket` catches handler errors, adapters ignore non-object messages) | Source only; test in increment 2 |
| Socket replacement | Present (`makeSocket` reconnects with backoff from 3.3 s to 60 s) | Source only; the half-open case is tested in increment 2 |

## Consequences

- The project carries copies of three upstream files and of the topic mapping, with the upstream MIT notices.
  A Trystero upgrade needs a new copy and a new run of the pair tests.
- A promise wrapper around a lease breaks socket release and failure reporting without any error.
  The pair test of increment 2 keeps the checks "no hub socket after `leave()`" and "the process exits".
- Without `maxUsers`, any holder of the room ID can open a WebRTC connection to both peers.
  `maxUsers` would not prevent that connection, and it would let two peers with the same role lock out the correct peer.
- With all three kinds and the default relay counts, a peer opens one socket per relay URL.

## Alternatives Considered

- **Stock Nostr strategy only.**
  No copied code, but one relay network; rejected by the owner's decision for three kinds.
- **Three stock rooms, one per kind.**
  No copied code, but up to three WebRTC connections per pair and three action sets to reconcile.
- **Wrapper objects around relay clients (the 0.26 pattern).**
  Falsified by the negative control.
- **`maxUsers: 2`.**
  Rejected for the reasons under Consequences; open to revision if the session layer needs a hard peer limit.
