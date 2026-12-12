/**
 * Messages between the peers (ADR 0003).
 * Control messages travel over a Trystero action; `end`, `ack` and `done` travel as text on the data channel, so
 * that `end` cannot overtake a chunk.
 * Each validator returns a new object with only the known fields, or `undefined`.
 */

export const version = 1;

export const limits = {
	/** Longest file name, in UTF-16 code units. */
	name: 255,
	/** Longest sender message, in UTF-16 code units. */
	message: 200,
	reason: 200,
	/** Longest text message on the data channel, in characters. */
	text: 1024,
	/** Largest control payload that Trystero may collect, in bytes. */
	control: 8192,
} as const;

export type Role = "sender" | "receiver";

/**
 * `offer` goes to each receiver the sender pairs with; only the first one carries `transfer`, so a receiver that
 * pairs after a lost connection learns nothing that lets it take over the transfer. A receiver that holds a paused
 * transfer answers with `resume`, which carries that value and the count its sink has stored.
 */
export type Offer = {
	readonly type: "offer";
	readonly name: string;
	readonly bytes: number;
	readonly digest: boolean;
	readonly transfer?: string;
	readonly message?: string;
};

export type Control =
	| { readonly type: "hello"; readonly version: number; readonly role: Role }
	| Offer
	| {
			readonly type: "resume";
			readonly transfer: string;
			readonly bytes: number;
	  }
	| { readonly type: "accept" | "refuse" | "busy" }
	| { readonly type: "abort"; readonly reason: string };

export type Data =
	| { readonly type: "ack"; readonly bytes: number }
	| { readonly type: "end"; readonly bytes: number; readonly digest?: string }
	| {
			readonly type: "done";
			readonly bytes: number;
			readonly complete: boolean;
			readonly digestMatch?: boolean;
	  };

/** A new transfer value: 16 bytes from the platform CSPRNG in base64url. */
export function transferValue(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

function isTransfer(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function isDigest(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	return Object.getPrototypeOf(value) === Object.prototype
		? (value as Fields)
		: undefined;
}

function count(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

function text(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length <= max;
}

function offer(message: Fields): Offer | undefined {
	const { name, bytes, digest, transfer, message: note } = message;
	if (!text(name, limits.name) || !count(bytes) || typeof digest !== "boolean")
		return undefined;
	if (transfer !== undefined && !isTransfer(transfer)) return undefined;
	if (note !== undefined && !text(note, limits.message)) return undefined;
	return {
		type: "offer",
		name,
		bytes,
		digest,
		...(transfer === undefined ? {} : { transfer }),
		...(note === undefined ? {} : { message: note }),
	};
}

export function control(value: unknown): Control | undefined {
	const message = fields(value);
	switch (message?.type) {
		case "hello":
			return count(message.version) &&
				(message.role === "sender" || message.role === "receiver")
				? { type: "hello", version: message.version, role: message.role }
				: undefined;
		case "offer":
			return offer(message);
		case "resume":
			return isTransfer(message.transfer) && count(message.bytes)
				? {
						type: "resume",
						transfer: message.transfer,
						bytes: message.bytes,
					}
				: undefined;
		case "accept":
		case "refuse":
		case "busy":
			return { type: message.type };
		case "abort":
			return text(message.reason, limits.reason)
				? { type: "abort", reason: message.reason }
				: undefined;
		default:
			return undefined;
	}
}

/** Parses one text message from the data channel. */
export function data(raw: string): Data | undefined {
	if (raw.length > limits.text) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return undefined;
	}
	const message = fields(parsed);
	if (!count(message?.bytes)) return undefined;
	switch (message.type) {
		case "ack":
			return { type: "ack", bytes: message.bytes };
		case "end":
			if (message.digest === undefined)
				return { type: "end", bytes: message.bytes };
			return isDigest(message.digest)
				? { type: "end", bytes: message.bytes, digest: message.digest }
				: undefined;
		case "done": {
			const { complete, digestMatch } = message;
			if (typeof complete !== "boolean") return undefined;
			if (digestMatch === undefined)
				return { type: "done", bytes: message.bytes, complete };
			return typeof digestMatch === "boolean"
				? { type: "done", bytes: message.bytes, complete, digestMatch }
				: undefined;
		}
		default:
			return undefined;
	}
}
