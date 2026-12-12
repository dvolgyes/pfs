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

## Amendment: the page database in a private window (2026-12-12)

Context: in a private Firefox window the page cannot use OPFS, but it can open an IndexedDB database.
When the user blocks site data, `indexedDB.open` also throws `SecurityError`.
A spike in a private window of the Playwright Firefox build measured the proportional set size (PSS) of all browser processes above the value before the transfer, in MiB:

| Path | File | Peak while writing | Peak during the download | Profile disk after writing |
| -- | -- | -- | -- | -- |
| Memory | 512 MiB | +523 | +1553 | +18 |
| Memory | 1024 MiB | +1030 | +3071 | +18 |
| Database, Blob parts | 512 MiB | +205 | +677 | +548 |
| Database, Blob parts | 1024 MiB | +273 | +1092 | +1076 |
| Database, byte parts | 512 MiB | +363 | +1527 | +546 |

Deleting the database frees the disk.
The download through an object URL adds anonymous memory of about the file size, which was still in use 3 s after the URL was revoked and the database deleted.
It is not known whether stock Firefox, or only the Playwright download handling, holds this memory, nor when Firefox frees it.

Decision of the owner: in such a window the page stores the file in a page database, warns above 512 MB and refuses above 2 GB.

- Without the save dialog, the page asks in turn for OPFS, then for a page database, and uses memory only when both are denied.
- The page database is one IndexedDB database for each copy, named `peer-file-send/incoming/<random id>` and held by a Web Lock of the same name.
  The page gathers about 1 MiB in memory and then stores it as one Blob part.
  A resume that cuts the file reads the kept bytes of the last part back into memory and deletes the parts from that part on; it does not write a slice of a stored Blob back into the database.
  `sweep` deletes the databases that no lock holds.
- Above 512 MB the page shows a warning below Accept and Refuse; above 2 GB it refuses without asking and names a normal window and the command-line tool.
  The limits are decimal, as the page shows sizes in decimal units.
- The quota check of OPFS applies to the page database too.
- The memory path keeps its 256 MiB limit and shows no new warning.

Consequences: the transfer itself stays at a few hundred MiB, but the download still needs about the file size in memory, which the warning states.
A 2 GB file was not received in a private window in a test; only the offer screen was tested at that size.

## Amendment: the download reads from the page database (2026-12-12)

Context: a 1.7 GB file crashed Firefox for Android in a private tab during the download; in a normal tab it arrived.
The commit read every part into memory and then deleted the database, because Firefox cannot read a database Blob after its database is deleted.
A 1.7 GB receive in a private window of the Playwright Firefox build measured the resident memory of the browser processes:

| Commit | From 100 % to "Received" | Largest process at "Received" | Largest process during the download | All processes, peak |
| -- | -- | -- | -- | -- |
| Reads the parts into memory | 6.9 s | 2.23 GB | 2.2 GB | 4.30 GB |
| Joins the stored Blobs | 0.3 s | 0.54 GB | 2.18 GB | 2.65 GB |

Decision of the owner: the commit joins the stored Blobs into one file without reading them, and the database stays until the user leaves the screen; `remove` and `sweep` delete it as before.
While the done screen shows, the file takes disk space twice, in the page database and in the download folder, as on the OPFS path.
The receiver shows "Saving the file." while the commit runs.

Consequences: the wait after 100 % and about 1.7 GB of the peak are gone, but the download from the page database still makes one Firefox process grow by about the file size.
The OPFS path did not grow in the same test, so the growth comes from the database Blobs, not from the download itself.
The warning and the limits stay.
It is not known whether Firefox for Android now receives 1.7 GB in a private tab.

## Amendment: at most 8 parts in the page database (2026-12-12)

Context: the growth of the download comes from the number of database Blobs that the file joins, not from the private window.
In Firefox 162 (Playwright build 1586), a File that joins 8 or fewer database Blobs downloads from disk, and one that joins 9 or more makes the parent process hold the whole file in anonymous memory until the page revokes the URL and deletes the database.
The limit was exact in repeated runs at 1000 MiB with 8, 9, 10, 11, 12, 16, 20, 27, 125 and 1000 records; the size of a record did not matter.
A normal window with the database store forced grew the same as a private window, so the private-mode encryption is not the cause.

Decision: `shelved` gets the size from the offer and stores parts of at least `size / 8` bytes (at least 1 MiB), so a file has at most 8 parts.
A 1.7 GB receive into the page database, by the page's own save code in the Playwright Firefox build, measured the growth of resident memory over the start:

| Parts | Write | Download | Parent, peak | Tab, peak | All processes, peak |
| -- | -- | -- | -- | -- | -- |
| 1 MiB each (1700 parts) | 7.9 s | 3.9 s | 1675 MB (download) | 115 MB | 1812 MB |
| 8 parts of 213 MiB | 5.4 s | 2.6 s | 250 MB (write) | 607 MB (write) | 719 MB |

Alternatives considered:

- Join the parts into 8 records at the commit: it worked at 1000 MiB, but at 1.7 GB it failed with a quota error, because Firefox keeps the space of a deleted record while the page still holds its Blob, and the page cannot force the garbage collection that releases it.
- Stream the download through a service worker: at 200 MiB the parent grew by 753 MB, more than the plain download.
- Join everything into one record: the join itself grew the parent by the file size.

Consequences: the memory need moves from the download to the write and is about a quarter of the file: the tab holds one part twice (the chunks and their Blob), and the parent holds one part while it stores it.
A resume that cuts inside a stored part reads up to one part into memory.
The limit of 8 comes from one Firefox version and can change; a later version with a lower limit brings the growth back but does not break the transfer.
The warning and the limits stay.

## Amendment: the database probe stores a Blob (2026-12-12)

Context: in a temporary context of the Playwright WebKit build (WebKit 27.2, build 2405), as in a private Safari window, `getDirectory` fails with `UnknownError`.
IndexedDB opens there and stores bytes, but every transaction that puts a Blob, even an empty one, aborts with "Error preparing Blob/File data to be stored in object store".
The probe only opened a database, so the page chose the page database, and every receive failed at its first part.

Decision: the probe stores a 1-byte Blob and chooses the page database only when that transaction completes; otherwise the page keeps the file in memory, with the 256 MiB limit.

Consequences: in the WebKit build, a temporary context receives into memory and starts the download, and it refuses a file over 256 MiB before it asks.
For a 250 MiB file in memory, the peak growth of all browser processes was 1107 MB in WebKit, 609 MB in a private Firefox window and 527 MB in Chromium Incognito, so a private Safari window needs about four times the file size.
Real Safari, on macOS or iOS, was not tested.
