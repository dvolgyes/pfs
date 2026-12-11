# ADR 0004: Web page without a bundler

Date: 2026-12-11.
Status: accepted for implementation; evidence from spike S5.

## Context

The owner wants as few dependencies as possible, including development tools.
The page needs three packages in the browser: `@trystero-p2p/core`, `@noble/secp256k1` and `mqtt`.
GitHub Pages serves static files and cannot set response headers, so the Content Security Policy must be a `meta` element.
An inline import map is a script for the policy, and the policy must not allow other inline scripts.

Facts read from the installed packages:

- `@trystero-p2p/core` 0.27.0 `dist/` has 32 `.mjs` files with no bare import (about 0.5 MiB on disk).
- `@noble/secp256k1` 3.3.0 `index.js` has no import (62 KiB).
- `mqtt` 5.17.0 ships `dist/mqtt.esm.js`, one self-contained ES module (346 KiB).
- That `mqtt` build runs its keepalive timers in a worker that it starts from a `blob:` URL (`worker-timers`), unless the option `timerVariant: "native"` is set.

## Decision

- `tsc` compiles `src/` to ES modules; no bundler and no minifier.
- A copy step places the three ESM builds under `dist/web/vendor/`.
- The page resolves the three bare specifiers through one inline import map.
- The build step computes the SHA-256 hash of the import map text and writes it into the policy: `script-src 'self' 'sha256-…'`, with `default-src 'none'` and a `connect-src` list.
- The copied MQTT adapter passes `timerVariant: "native"` to `mqtt.connect`, so the policy needs no `worker-src blob:`.

## Evidence (spike S5)

Setup: Playwright 1.66.0 with Chromium (build 1259) and Firefox 162.0, headless, a static server on loopback, the local relay hub, the composite strategy of ADR 0001, no ICE servers.
Each case joined two pages and passed one action message in each direction.
One run per case; the runner is `spikes/s5/run.mjs` at the commit that adds this file.

| Policy and module set | Relay kinds | Chromium pair | Firefox pair | Chromium with Firefox |
| -- | -- | -- | -- | -- |
| Hash of the import map | Tracker; Nostr; MQTT; all three | Met in 4 of 4 | Met in 4 of 4 | Met in 4 of 4 |
| Hash, plus `worker-src blob:` | MQTT | Met | Met | Met |
| Hash, MQTT with native timers | MQTT; all three | Met in 2 of 2 | Met in 2 of 2 | Met in 2 of 2 |
| No hash (control) | All three | Page script did not load | Page script did not load | Page script did not load |

- Time from navigation to the message exchange: 367 ms to 440 ms in Chromium, 930 ms to 1605 ms in Firefox.
- In every case the policy blocked a test inline script without a hash, in both browsers.
- In the control case both browsers refused the bare specifier `@trystero-p2p/core`, which shows that the hash is what admits the import map.
- With the stock `mqtt` timers and no `worker-src`, both browsers reported a `worker-src` violation for a `blob:` URL.
  The pair still met within the test time; the effect on the keepalive after the first minute was not measured.
- With native timers no `worker-src` violation occurred.
- No hub socket was open 500 ms after `room.leave()` in any case.
- Firefox requested `/favicon.ico` and reported an `img-src` violation.

## Consequences

- The page loads 34 vendored module files and its own modules without a bundle step; the first load is larger than a bundle would be.
  No size or load-time limit is set.
- A change of the import map changes the hash; the build step owns both, and a browser test must fail when they differ.
- Native timers are throttled in background tabs, so an MQTT keepalive can be late there.
  The tracker and Nostr adapters use native timers as well, and MQTT is one of three relay kinds.
- The page must declare its own icon and allow it in the policy, or Firefox reports a violation on each load.
- Safari was not tested.

## Alternatives Considered

- **One dev-only bundler (esbuild or Vite).**
  One file and a smaller download, but a build dependency that the owner wants to avoid; not needed, because the prediction held.
- **`worker-src blob:` with the stock MQTT timers.**
  Keeps upstream behaviour in background tabs, but widens the policy for every script on the page.
- **External import map file.**
  Would need no hash.
  Not tested; the assumption that browsers load only inline import maps comes from memory and was not checked against current documentation.
