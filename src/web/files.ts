/** Browser files as the transfer sees them. Fault texts go to the peer too, so they name no local path. */

import type { Offered } from "../p2p/sender.ts";

/**
 * A picked file to send under `name`. A browser File is a snapshot: a read after the file changed on disk fails, so
 * the read reports the change as a fault.
 */
export function offered(file: File, name: string): Offered {
	return {
		name,
		bytes: file.size,
		read: (offset, length) =>
			file
				.slice(offset, offset + length)
				.arrayBuffer()
				.then(
					(buffer) => new Uint8Array(buffer),
					() => ({
						error:
							"Reading the file failed: it changed or became unreadable after it was picked.",
					}),
				),
		unchanged: async () => true,
	};
}
