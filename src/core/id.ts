/** Room ID, its text form, the derived room name and the link (ADR 0002). */

import { read } from "./phrase.ts";

export type Parsed =
	| { readonly ok: true; readonly id: string }
	| { readonly ok: false; readonly error: string };

export const appId = "github.com/dvolgyes/peer-file-send";

/** The ID sizes in bits that the owner selected; a phrase always gives 128 bits. */
export const sizes = [64, 128] as const;
export type Bits = (typeof sizes)[number];

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const lengths: Readonly<Record<Bits, number>> = {
	64: 16,
	128: 28,
};
const iterations = 600_000;
const encoder = new TextEncoder();

async function checkBits(bytes: Uint8Array, count: number): Promise<bigint> {
	const label = encoder.encode("peer-file-send|id-check|v1");
	const data = new Uint8Array(label.length + bytes.length);
	data.set(label);
	data.set(bytes, label.length);
	const hash = new DataView(await crypto.subtle.digest("SHA-256", data));
	return BigInt(hash.getUint32(0) >>> (32 - count));
}

async function pbkdf2(
	secret: Uint8Array<ArrayBuffer>,
	salt: string,
	bits: number,
): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, [
		"deriveBits",
	]);
	const params = {
		name: "PBKDF2",
		hash: "SHA-256",
		salt: encoder.encode(salt),
		iterations,
	};
	return new Uint8Array(await crypto.subtle.deriveBits(params, key, bits));
}

async function toText(bytes: Uint8Array): Promise<string> {
	const length = lengths[(bytes.length * 8) as Bits];
	const count = length * 5 - bytes.length * 8;
	let bits = 0n;
	for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
	bits = (bits << BigInt(count)) | (await checkBits(bytes, count));
	let text = "";
	for (let index = length - 1; index >= 0; index--)
		text += alphabet[Number((bits >> BigInt(index * 5)) & 31n)];
	return text;
}

/** The canonical ID of 8 or 16 bytes that the caller derived, with its check bits. */
export async function fromBytes(bytes: Uint8Array): Promise<string> {
	if (!sizes.some((bits) => bits === bytes.length * 8))
		throw new RangeError(
			`an ID has ${sizes.join(" or ")} bits, not ${bytes.length * 8}`,
		);
	return toText(bytes);
}

/** The size of a canonical ID, from its length. */
export function bitsOf(id: string): Bits | undefined {
	return sizes.find((bits) => lengths[bits] === id.length);
}

function toBytes(id: string, size: Bits): Uint8Array<ArrayBuffer> {
	let bits = 0n;
	for (const char of id) bits = (bits << 5n) | BigInt(alphabet.indexOf(char));
	bits >>= BigInt(id.length * 5 - size);
	const bytes = new Uint8Array(size / 8);
	for (let index = bytes.length - 1; index >= 0; index--) {
		bytes[index] = Number(bits & 255n);
		bits >>= 8n;
	}
	return bytes;
}

/** A new random ID in canonical form: upper-case characters without hyphens. */
export async function create(bits: Bits = 128): Promise<string> {
	return toText(crypto.getRandomValues(new Uint8Array(bits / 8)));
}

/**
 * The 128-bit ID of a phrase: PBKDF2-SHA256 of the list words that `read` finds, joined by single spaces, so that
 * both people get the same ID from the same spoken words.
 */
export async function fromPhrase(text: string): Promise<Parsed> {
	const found = read(text);
	if (!found.ok) return found;
	const secret = encoder.encode(found.words.join(" "));
	return {
		ok: true,
		id: await toText(await pbkdf2(secret, "peer-file-send|phrase|v1", 128)),
	};
}

/** Reads typed or pasted text; refuses foreign characters, a wrong length and wrong check bits. */
export async function parse(text: string): Promise<Parsed> {
	const id = text
		.replace(/[\s-]/g, "")
		.toUpperCase()
		.replaceAll("O", "0")
		.replace(/[IL]/g, "1");
	if (!/^[0-9A-HJKMNP-TV-Z]*$/.test(id))
		return {
			ok: false,
			error: "The code has characters that are not allowed.",
		};
	const size = bitsOf(id);
	if (size === undefined)
		return {
			ok: false,
			error: `The code has ${id.length} characters; it must have ${Object.values(lengths).join(", ")}.`,
		};
	if ((await toText(toBytes(id, size))) !== id)
		return { ok: false, error: "The code has a typing error." };
	return { ok: true, id };
}

/** Groups of four characters, joined by hyphens, for display. */
export function group(id: string): string {
	return id.match(/.{1,4}/g)?.join("-") ?? id;
}

/**
 * The Trystero room name: 22 base64url characters of a PBKDF2-SHA256 derivation of the ID bytes.
 * The slow derivation raises the cost of an offline search over short IDs by a relay observer.
 * The salt carries the size because HMAC pads short keys with zero bytes.
 */
export async function roomName(id: string): Promise<string> {
	const size = bitsOf(id);
	if (size === undefined) throw new Error("roomName needs a parsed ID");
	const hash = await pbkdf2(
		toBytes(id, size),
		`peer-file-send|room|v1|${size}`,
		256,
	);
	return btoa(String.fromCharCode(...hash))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.slice(0, 22);
}

/** The page link: the base URL with the canonical ID as its fragment. */
export function link(base: string, id: string): string {
	const url = new URL(base);
	url.hash = id;
	return url.href;
}

export type Entry =
	| { readonly kind: "empty" }
	| { readonly kind: "code"; readonly id: string }
	| { readonly kind: "words"; readonly words: readonly string[] }
	| { readonly kind: "error"; readonly error: string };

/**
 * Reads a code, a link or a phrase. A phrase is only read here, so that the user can check the words; its ID comes
 * from `fromPhrase`.
 */
export async function understand(text: string): Promise<Entry> {
	if (text.trim() === "") return { kind: "empty" };
	const code = await fromLink(text);
	if (code.ok) return { kind: "code", id: code.id };
	const found = read(text);
	if (found.ok) return { kind: "words", words: found.words };
	return {
		kind: "error",
		error: /[0-9#-]|:\/\//.test(text) ? code.error : found.error,
	};
}

/**
 * The ID from a scanned or pasted value: a bare code, or the fragment of a URL. The URL itself is never used.
 * The fragment ends at the first character that no code has, so brackets, punctuation and words that a chat or mail
 * program puts around a link do not matter, and `%23` counts as `#`; the checksum refuses a wrong cut.
 */
export async function fromLink(text: string): Promise<Parsed> {
	const value = text.trim();
	const mark = /#|%23/i.exec(value);
	if (mark !== null)
		return parse(
			/^[0-9A-Za-z-]*/.exec(value.slice(mark.index + mark[0].length))?.[0] ??
				"",
		);
	if (/^[\s0-9A-Za-z-]+$/.test(value)) return parse(value);
	if (value.includes("://"))
		return {
			ok: false,
			error:
				"The link has no code. Copy the whole link, with the part after #.",
		};
	return { ok: false, error: "The text holds no code." };
}
