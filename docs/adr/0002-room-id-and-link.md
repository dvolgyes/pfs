# ADR 0002: Room ID, derived room name, and link

Date: 2026-12-11.
Status: accepted for development; **not reviewed by a cryptography specialist**, which the release gate in `PLAN.md` requires.

## Context

Two parties find each other through public relays with one shared value, the room ID.
Anyone who holds the ID can join the room, so the ID is the only secret.
The owner decided:

- a random ID of 64, 96 or 128 bits, selected in discrete steps on the page and with `--bits N` in the CLI;
- a phrase of words as a second form, which always gives a 128-bit ID;
- a minimum of about 64 bits of search work for every form, where the slow room-name derivation counts;
- a link and a QR code with the ID in the URL fragment.

The owner is the risk owner and accepted that IDs shorter than 128 bits give less margin against an offline search.

Facts read from the Trystero 0.27.0 sources:

- The relay topic is a fast hash of `appId` and the room name, without the password.
  Nostr and MQTT relays show topics to any observer, so an observer can test guesses of the ID offline.
- The password feeds PBKDF2-SHA256 with 600,000 iterations, and the derived key encrypts the signaling messages.
- The handshake is signed and bound to the DTLS fingerprints.

Measured on 2026-12-11 on one core of the development machine (Node 22.22.1): PBKDF2-SHA256 with 600,000 iterations takes 0.160 s.
One iteration is two SHA-256 compressions, so one PBKDF2 call costs about 2^20 compressions, against one compression for a fast hash of a short input.
This ADR counts 19 bits of work for one PBKDF2 call (log2 600,000 = 19.19).

## Decision

**Random ID.**
8, 12 or 16 bytes from `crypto.getRandomValues`; 128 bits is the default.

**Text form.**
Crockford base32 (alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`), shown in groups of four with hyphens.

| ID bits | Characters | Check bits |
| -- | -- | -- |
| 64 | 16 | 16 |
| 96 | 22 | 14 |
| 128 | 28 | 12 |

The text holds the ID bits followed by the check bits, which fill the last character.
The check bits are the first bits of `SHA-256("peer-file-send|id-check|v1" || ID bytes)`.
A reader accepts lower case, ignores hyphens and white space, and reads `O` as `0` and `I` or `L` as `1`.
A reader gets the size from the length, and refuses any other character, any other length, and wrong check bits, before any network activity.
The canonical string is the upper-case characters without hyphens.

**Phrase.**
The sender's tool draws 4 or more words from the BIP39 English list (2048 words, 11 bits each, vendored with a pinned hash).
The reader (`src/core/phrase.ts`) tolerates typed input, as the owner required: it removes accents, keeps the letters a to z, and treats every other character as a separator hint.
It then finds, by dynamic programming, the sequence of list words with the lowest cost, where one edit (insert, delete, change, or swap of two adjacent letters) costs 2, and a word boundary without a separator or a separator inside a word costs 1.
A word may have one edit, or two if it has more than 4 letters.
Two different word sequences with the same lowest cost are refused, because a wrong guess gives another room and the receiver then waits without an error.
The reader also refuses fewer than 4 or more than 24 words, and more than 240 letters.
The CLI and the page show the words that were read before they connect.
The ID is `PBKDF2-SHA256(words joined by one space, salt "peer-file-send|phrase|v1", 600,000 iterations)`, 128 bits, in the text form above.
The link and the QR code carry this ID, not the words.
Free text is not accepted as a phrase, because its entropy is unknown.

**Room name.**
The first 22 base64url characters of `PBKDF2-SHA256(ID bytes, salt "peer-file-send|room|v1|" + ID bits, 600,000 iterations, 256 bits)`.
The salt carries the size because HMAC pads a short key with zero bytes: without it, the 64-bit ID `X` and the 96-bit ID `X || 0x00000000` give the same room.
A unit test holds this case.

**Search work** (ID entropy plus 19 bits per PBKDF2 call on the guess path):

| Form | Entropy | Work |
| -- | -- | -- |
| 64-bit code | 64 | about 83 |
| 96-bit code | 96 | about 115 |
| 128-bit code | 128 | about 147 |
| 4 words | 44 | about 63 + 19 for the phrase derivation |
| 6 words | 66 | about 85 + 19 for the phrase derivation |

**Password.**
The canonical string is the Trystero `password`.

**`appId`.**
`github.com/dvolgyes/peer-file-send`.

**Link.**
`https://dvolgyes.github.io/peer-file-send/#` followed by the canonical string, without hyphens.
The page reads the fragment, then removes it from the address bar with `history.replaceState`.
The fragment is not sent to the web server.

## Consequences

- The check bits detect typing errors; they are not a security control.
  A random wrong 128-bit code passes them with a probability of 1 in 4096.
- A phrase has no check word: a typo that gives another list word gives another ID, and the receiver waits without a peer.
  Measured on 2026-12-11 with one random edit in one word of 1000 random 4-word phrases: with spaces, 809 read correctly, 185 were refused and 6 read wrongly; without spaces, 792, 200 and 8.
  Every wrong reading came from a typo that made other list words, for example "chat" typed as "hat", or "endorse" as "endhorse".
  The same check without typos read 300 of 300 unspaced phrases correctly.
- The reader takes about 0.1 s for 4 words and 0.7 s for 24 words on one desktop core, because it compares each letter position with all 2048 words.
- A person who sees the ID, the phrase or the link, for example in a chat history or on a shared screen, can receive the file.
  The sender is not authenticated to the receiver.
- The room name and the password both derive from the ID, so a compromise of the ID compromises both.
- An attacker gains a transfer only by finding the ID and joining before the receiver, because the sender serves only the first receiver.
  A search that ends after the session gives the content of the recorded signaling messages (network addresses and DTLS fingerprints), not the file.
- Each derivation costs about 0.16 s per call on a desktop core and more on a phone; the page shows progress while it derives.
- The ID is used for one transfer session; the tool creates a new one for each `send`.
- A change of any derivation string, of the iteration count or of the text form makes old and new versions unable to meet; the `v1` labels exist for that migration.

## Open for specialist review

- The ID lengths, the 64-bit floor and the counting of PBKDF2 work as bits of security.
- The PBKDF2 parameters for the room name and the phrase, and the fixed salts.
- The reuse of the ID text as the Trystero password, which runs a second PBKDF2 over the same secret.
- The lifetime rule "one ID per session" and the absence of rotation inside a session.

## Alternatives Considered

- **Short code with a PAKE (as magic-wormhole does).**
  Short codes with strong guarantees, but it needs custom protocol code, a PAKE library and a rendezvous that limits guesses; public relays do not limit guesses.
- **32-bit codes.**
  Rejected by the owner's 64-bit floor: with 19 bits of work added, about 2^51 compressions remain, which one current GPU does in about a day (an estimate from published SHA-256 rates, not measured here).
- **Free-text passphrase.**
  Easier to choose, but its entropy is unknown and a dictionary search is cheap.
- **A memory-hard function (scrypt or Argon2) for the room name.**
  More cost for a GPU attacker, but it needs a dependency in the browser; PBKDF2 is native in WebCrypto and Node.
- **SHA-256 of the ID for the room name.**
  The first version of this ADR; one fast hash per guess gives no margin for codes shorter than 128 bits.
- **Crockford's own check symbol (modulo 37).**
  It adds five symbols outside the alphabet, which are awkward in a URL fragment and in speech.
- **ID in the URL query.**
  The web server and its logs would see the ID.
