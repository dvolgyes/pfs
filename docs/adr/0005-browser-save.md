# ADR 0005: Where the page stores a received file

Date: 2026-12-11.
Status: accepted for implementation; evidence from spike S4 and the page receive tests.

## Context

The page receives files that can be larger than the memory of the tab.
The bytes must go to disk while they arrive, and a failed or cancelled transfer must not leave a complete-looking file.
Firefox has no `showSaveFilePicker`, and Safari is not tested (PLAN.md).
The page is static on GitHub Pages under the shared origin `dvolgyes.github.io`.

## Decision

- Where `showSaveFilePicker` exists, the Accept click opens it before any `await`, because the dialog needs a user activation.
  The bytes go to the chosen file through `createWritable`; a failed transfer aborts the writable.
- Elsewhere the page writes a copy into the origin-private file system (OPFS), in `incoming/<random id>/copy`.
  After the transfer, the page starts the download of the copy through an object URL by itself, because the Accept click is the consent (owner decision, 2026-12-12).
  A Save button stays for a download that the browser blocked.
  The page deletes the copy when the user leaves the receive screen.
- Each copy folder is held by the Web Lock `peer-file-send/incoming/<id>`.
  At start the page deletes every copy folder whose lock is free, so copies of a closed or crashed tab do not stay, and copies of other open tabs are kept.
- Without the save dialog, the page refuses an offer larger than `quota - usage` from `navigator.storage.estimate()`, before it asks the user, and names the command-line tool and Chromium as alternatives.
- The service worker download stream is not used.

## Evidence (spike S4)

Setup: Playwright with Chromium and Firefox, headless, a static server on loopback; the runner is `spikes/s4/run.mjs`.
Memory is the summed proportional set size of all browser processes.
One run per case.

- `showSaveFilePicker` exists in Chromium and not in Firefox.
- Both fallbacks delivered the file in both browsers: a service worker that streams a download, and an OPFS copy with an object-URL download.
- Firefox, service worker without keepalive messages: downloads were truncated, and the browser still reported them as complete.
- Firefox, service worker with a message every 10 s: the memory peaked at 1520 MiB.
  The cause was not found, and the file size of that case is not recorded here.
- OPFS with a 256 MiB file: Chromium went from 162 MiB to 433 MiB, Firefox from 354 MiB to 463 MiB.
- An aborted OPFS write leaves a 0-byte entry; `removeEntry` deletes it.
- Deleting the OPFS file right after the download link is clicked breaks the download.
- Quota reported by `navigator.storage.estimate()`: about 10 GiB in Chromium and 3 GiB in Firefox on the test machine.
- The OPFS download works under the page's strict policy; the service worker download needs a navigation through `location.href` or `frame-src 'self'`.

Evidence from the page receive tests (`tests/browser/transfer.spec.ts`, Chromium and Firefox):

- Chromium keeps a swap file `<name>.crswap` next to an OPFS file while a writable is open.
  A copy as a single file therefore left a second entry; the copy is now a folder, deleted with `recursive: true`.
- A save dialog replaced by an init script that requires a user activation passes, so the dialog opens inside the click.
- After a cancel during a 64 MiB transfer, and after leaving a completed one, `incoming` is empty.

## Consequences

- In Firefox the file sits twice on disk for a short time: the OPFS copy and the download.
  The quota caps the file size in Firefox at about 3 GiB minus the usage.
- The copy lives until the user leaves the receive screen, because a download started from an object URL may still read it.
- A native save dialog in Chromium may leave a 0-byte file after a failed transfer.
  The page does not delete it, because the user may have chosen an existing file to replace.
- An OPFS copy of a crashed tab stays until the next page start in the same browser profile.
- The checks use replaced `showSaveFilePicker` and `estimate`; the native dialog and a real full quota are not tested.

## Alternatives Considered

- **Service worker download stream.**
  No second copy and no quota limit, but Firefox truncated downloads silently without keepalive messages, the memory with keepalive messages was high and unexplained, and the policy would need `frame-src 'self'` or a navigation.
- **Collect the file in memory as a Blob.**
  Simple, but the tab memory grows with the file size.
- **Delete the copy right after the download starts.**
  Frees the disk earlier, but S4 showed that it breaks the download.

## Amendment: a window without page storage (2026-12-11)

Context: Firefox 162 rejects `navigator.storage.getDirectory()` with `SecurityError` in a private window and when the site may not store data.
The page then failed only after the user clicked Accept, with "Opening the page storage failed (SecurityError)".

Decision of the owner: in such a window the page keeps the file in memory, up to 256 MiB.

- Without the save dialog, the page first tests `getDirectory()`, before it asks the user.
- If the test fails, it refuses an offer above 256 MiB without asking, and names a normal window and the command-line tool as alternatives.
- Otherwise it collects the parts in memory and builds one `File` at the commit, which the Save button downloads as before.
  Leaving the receive screen drops the file.
- Where the page storage works, nothing changes; the memory path is not a fallback for a full quota.

Consequences: in that case the tab memory reaches the file size, and probably about twice the file size for a short time while the `File` is built; this was not measured.
Chromium allows the page storage in an Incognito window, so its tests deny the storage with an init script; the Firefox tests use a real private window.
