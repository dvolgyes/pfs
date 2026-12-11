/** Room ID, its text form, the derived room name and the link (ADR 0002). */

import { words } from "../vendor/bip39.ts";

export type Parsed =
	| { readonly ok: true; readonly id: string }
	| { readonly ok: false; readonly error: string };

export const appId = "github.com/dvolgyes/peer-file-send";

/** The ID sizes in bits that the owner selected; a phrase always gives 128 bits. */
export const sizes = [64, 96, 128] as const;
export type Bits = (typeof sizes)[number];

/** The fewest words in a phrase. */
export const minWords = 4;

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const known: ReadonlySet<string> = new Set(words);
const lengths: Readonly<Record<Bits, number>> = {
	64: 16,
	96: 22,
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
 * A new phrase of BIP39 words. Each word carries 11 bits, so the 4-word minimum gives 44 bits; with the slow room
 * derivation that is about 63 bits of search work.
 */
export function phrase(count = minWords): string {
	if (!Number.isInteger(count) || count < minWords)
		throw new RangeError(`a phrase needs at least ${minWords} words`);
	return Array.from(
		crypto.getRandomValues(new Uint16Array(count)),
		(value) => words[value & 2047],
	).join(" ");
}

/**
 * The 128-bit ID of a phrase: PBKDF2-SHA256 of its BIP39 words after NFKC and lower case, joined by single spaces,
 * so that both people get the same ID from the same spoken words.
 */
export async function fromPhrase(text: string): Promise<Parsed> {
	const parts = text
		.normalize("NFKC")
		.toLowerCase()
		.split(/[\s-]+/)
		.filter((part) => part !== "");
	const wrong = parts.findIndex((part) => !known.has(part));
	if (wrong >= 0)
		return {
			ok: false,
			error: `Word ${wrong + 1} is not in the word list.`,
		};
	if (parts.length < minWords)
		return {
			ok: false,
			error: `The phrase has ${parts.length} words; it needs at least ${minWords}.`,
		};
	const secret = encoder.encode(parts.join(" "));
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

/** The ID from a scanned or pasted value: a bare code, or the fragment of a URL. The URL itself is never used. */
export async function fromLink(text: string): Promise<Parsed> {
	const value = text.trim();
	const mark = value.indexOf("#");
	if (mark >= 0) return parse(value.slice(mark + 1));
	if (/^[\s0-9A-Za-z-]+$/.test(value)) return parse(value);
	return { ok: false, error: "The text holds no code." };
}
