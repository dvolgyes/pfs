import { open } from "node:fs/promises";
import { basename } from "node:path";
import type { Offered } from "../p2p/sender.ts";
import { attempt, type Failure, failed } from "./fault.ts";

/** An offered file that keeps its handle open; `close` releases it. */
export interface File extends Offered {
	close(): Promise<void>;
}

/**
 * Opens a regular file for sending. The name is the last path segment, unchecked; the reads and the change check
 * use the open handle, so a file renamed or replaced after the offer still sends the bytes that were offered.
 */
export async function source(path: string): Promise<File | Failure> {
	const handle = await attempt("Opening the file", () => open(path, "r"));
	if (failed(handle)) return handle;
	const first = await attempt("Reading the file size", () => handle.stat());
	if (failed(first) || !first.isFile()) {
		await attempt("Closing the file", () => handle.close());
		return failed(first)
			? first
			: { code: "EISDIR", error: "Only a regular file can be sent." };
	}
	return {
		name: basename(path),
		bytes: first.size,
		async read(offset, length) {
			const buffer = new Uint8Array(length);
			const done = await attempt("Reading the file", () =>
				handle.read(buffer, 0, length, offset),
			);
			return failed(done) ? done : buffer.subarray(0, done.bytesRead);
		},
		async unchanged() {
			const now = await attempt("Reading the file size", () => handle.stat());
			return (
				!failed(now) && now.size === first.size && now.mtimeMs === first.mtimeMs
			);
		},
		async close() {
			await attempt("Closing the file", () => handle.close());
		},
	};
}
