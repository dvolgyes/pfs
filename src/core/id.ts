/** Room ID, its text form, the derived room name and the link (ADR 0002). */

export type Parsed =
	| { readonly ok: true; readonly id: string }
	| { readonly ok: false; readonly error: string };

export const appId = "github.com/dvolgyes/peer-file-send";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const size = 28;
const encoder = new TextEncoder();

async function sha256(label: string, bytes: Uint8Array): Promise<Uint8Array> {
	const prefix = encoder.encode(label);
	const data = new Uint8Array(prefix.length + bytes.length);
	data.set(prefix);
	data.set(bytes, prefix.length);
	return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

async function checkBits(bytes: Uint8Array): Promise<number> {
	const hash = await sha256("peer-file-send|id-check|v1", bytes);
	return ((hash[0] ?? 0) << 4) | ((hash[1] ?? 0) >> 4);
}

function toText(bytes: Uint8Array, check: number): string {
	let bits = 0n;
	for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
	bits = (bits << 12n) | BigInt(check);
	let text = "";
	for (let index = size - 1; index >= 0; index--)
		text += alphabet[Number((bits >> BigInt(index * 5)) & 31n)];
	return text;
}

function toBytes(id: string): Uint8Array {
	let bits = 0n;
	for (const char of id) bits = (bits << 5n) | BigInt(alphabet.indexOf(char));
	bits >>= 12n;
	const bytes = new Uint8Array(16);
	for (let index = 15; index >= 0; index--) {
		bytes[index] = Number(bits & 255n);
		bits >>= 8n;
	}
	return bytes;
}

/** A new random ID in canonical form: 28 upper-case characters without hyphens. */
export async function create(): Promise<string> {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return toText(bytes, await checkBits(bytes));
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
	if (id.length !== size)
		return {
			ok: false,
			error: `The code has ${id.length} characters; it must have ${size}.`,
		};
	const bytes = toBytes(id);
	if (toText(bytes, await checkBits(bytes)) !== id)
		return { ok: false, error: "The code has a typing error." };
	return { ok: true, id };
}

/** Seven groups of four characters, joined by hyphens, for display. */
export function group(id: string): string {
	return id.match(/.{1,4}/g)?.join("-") ?? id;
}

/** The Trystero room name: the first 22 base64url characters of a SHA-256 derivation of the ID. */
export async function roomName(id: string): Promise<string> {
	const hash = await sha256("peer-file-send|room|v1|", toBytes(id));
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
