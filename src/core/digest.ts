/**
 * The optional chained digest (PLAN.md, "Integrity"): R0 = H("peer-file-send|chain|v1"), Ri = H(R(i-1) || block i)
 * over fixed 64 KiB blocks of the content, and the value is H(Rn || rest), with a possibly empty rest.
 * The blocks follow file positions, so a resumed transfer gets the same value whatever the message sizes were.
 * It detects faults in our own chunk and sink code; it is not a security control and it differs from `sha256sum`.
 */

export const block = 65536;

/** A hash function: the platform's native SHA-256 now, another one later if measurements call for it. */
export type Hash = (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

export interface Chain {
	/** The count of bytes added. */
	readonly bytes: number;
	/** Adds the next bytes; the chain copies them, so the caller may reuse its buffer. */
	add(data: Uint8Array): Promise<void>;
	/** The value over all bytes added so far, as 64 lower-case hex digits; the chain can continue after it. */
	value(): Promise<string>;
}

export const sha256: Hash = async (data) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", data));

function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

/** A new chain over `hash`; the calls to `add` must not overlap. */
export function chain(hash: Hash): Chain {
	let state: Uint8Array | undefined;
	let size = 0;
	let fill = 0;
	const buffer = new Uint8Array(32 + block);
	const step = async (length: number) => {
		state ??= await hash(new TextEncoder().encode("peer-file-send|chain|v1"));
		buffer.set(state);
		return hash(buffer.subarray(0, 32 + length));
	};
	return {
		get bytes() {
			return size;
		},
		async add(data) {
			let offset = 0;
			while (offset < data.length) {
				const count = Math.min(block - fill, data.length - offset);
				buffer.set(data.subarray(offset, offset + count), 32 + fill);
				fill += count;
				offset += count;
				if (fill === block) {
					state = await step(block);
					fill = 0;
				}
			}
			size += data.length;
		},
		async value() {
			return hex(await step(fill));
		},
	};
}
