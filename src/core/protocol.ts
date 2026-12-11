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
	reason: 200,
	/** Longest text message on the data channel, in characters. */
	text: 1024,
	/** Largest control payload that Trystero may collect, in bytes. */
	control: 8192,
} as const;

export type Role = "sender" | "receiver";

export type Control =
	| { readonly type: "hello"; readonly version: number; readonly role: Role }
	| { readonly type: "offer"; readonly name: string; readonly bytes: number }
	| { readonly type: "accept" | "refuse" | "busy" }
	| { readonly type: "abort"; readonly reason: string };

export type Data =
	| { readonly type: "end" | "ack"; readonly bytes: number }
	| {
			readonly type: "done";
			readonly bytes: number;
			readonly complete: boolean;
	  };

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

export function control(value: unknown): Control | undefined {
	const message = fields(value);
	switch (message?.type) {
		case "hello":
			return count(message.version) &&
				(message.role === "sender" || message.role === "receiver")
				? { type: "hello", version: message.version, role: message.role }
				: undefined;
		case "offer":
			return text(message.name, limits.name) && count(message.bytes)
				? { type: "offer", name: message.name, bytes: message.bytes }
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
		case "end":
		case "ack":
			return { type: message.type, bytes: message.bytes };
		case "done":
			return typeof message.complete === "boolean"
				? { type: "done", bytes: message.bytes, complete: message.complete }
				: undefined;
		default:
			return undefined;
	}
}
