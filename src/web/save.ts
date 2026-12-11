/**
 * Where the page stores a received file: the file the user picked in the save dialog, or a copy in the
 * origin-private file system that a download link then offers. Fault texts go to the sender too, so they name no
 * local path.
 */

import type { Fault } from "../core/transfer.ts";
import type { Store } from "../p2p/receiver.ts";

/** The save dialog of Chromium browsers; it needs a user activation, so only a click handler may open it. */
export type Picker = (options: {
	suggestedName: string;
}) => Promise<FileSystemFileHandle>;

/** A copy in the origin-private file system. */
export interface Staged {
	readonly store: Store;
	/** The stored bytes, for a download link after the commit. */
	file(): Promise<File | Fault>;
	/** Deletes the copy; a download that is still running from it then fails. */
	remove(): Promise<Fault | undefined>;
}

const folder = "incoming";
const prefix = "peer-file-send/incoming/";

function fail(action: string): (error: unknown) => Fault {
	return (error) => ({
		error: `${action} failed (${error instanceof Error ? error.name : "unknown error"}).`,
	});
}

function settle<T>(action: string, work: Promise<T>): Promise<T | Fault> {
	return work.then((value) => value, fail(action));
}

function done(
	action: string,
	work: Promise<unknown>,
): Promise<Fault | undefined> {
	return work.then(() => undefined, fail(action));
}

function store(
	writable: FileSystemWritableFileStream,
	name: string,
	gone: () => Promise<Fault | undefined>,
): Store {
	return {
		write: (data) =>
			done("Writing the file", writable.write(data as Uint8Array<ArrayBuffer>)),
		truncate: (bytes) => done("Cutting the file", writable.truncate(bytes)),
		commit: async () =>
			(await done("Saving the file", writable.close())) ?? { saved: name },
		async discard() {
			const stopped = await done("Stopping the file", writable.abort());
			return (await gone()) ?? stopped;
		},
	};
}

/** Writes into the file that the save dialog returned; the browser shows the bytes there only after the commit. */
export async function chosen(
	handle: FileSystemFileHandle,
): Promise<Store | Fault> {
	const writable = await settle("Opening the file", handle.createWritable());
	if ("error" in writable) return writable;
	return store(writable, handle.name, async () => undefined);
}

/** Holds a Web Lock until the returned function is called. */
function hold(name: string): Promise<() => void> {
	return new Promise((held) => {
		void navigator.locks.request(
			name,
			() => new Promise<void>((release) => held(release)),
		);
	});
}

function incoming(): Promise<FileSystemDirectoryHandle | Fault> {
	return settle(
		"Opening the page storage",
		navigator.storage
			.getDirectory()
			.then((root) => root.getDirectoryHandle(folder, { create: true })),
	);
}

/**
 * Stores the file as a copy in a folder with a random name in the origin-private file system. The browser may keep
 * its own files next to the copy, such as a swap file. A Web Lock marks the folder as in use, so that `sweep` in
 * another tab leaves it alone.
 */
export async function staged(name: string): Promise<Staged | Fault> {
	const id = crypto.randomUUID();
	const release = await hold(prefix + id);
	const dir = await incoming();
	if ("error" in dir) {
		release();
		return dir;
	}
	const remove = async (): Promise<Fault | undefined> => {
		const fault = await dir.removeEntry(id, { recursive: true }).then(
			() => undefined,
			(error: unknown) =>
				error instanceof DOMException && error.name === "NotFoundError"
					? undefined
					: fail("Deleting the copy")(error),
		);
		release();
		return fault;
	};
	const handle = await settle(
		"Creating the file",
		dir
			.getDirectoryHandle(id, { create: true })
			.then((own) => own.getFileHandle("copy", { create: true })),
	);
	if ("error" in handle) {
		await remove();
		return handle;
	}
	const writable = await settle("Opening the file", handle.createWritable());
	if ("error" in writable) {
		await remove();
		return writable;
	}
	return {
		store: store(writable, name, remove),
		file: () => settle("Reading the copy", handle.getFile()),
		remove,
	};
}

/** The largest file that the page keeps in memory, when the browser denies it the origin-private file system. */
export const cap = 256 * 1024 * 1024;

/** Whether the browser lets the page use the origin-private file system; Firefox denies it in a private window. */
export function usable(): Promise<boolean> {
	return navigator.storage.getDirectory().then(
		() => true,
		() => false,
	);
}

/**
 * Keeps the file in memory, for a browser that denies the page its storage. The caller bounds the size with `cap`
 * before it accepts the offer; the transfer refuses bytes beyond the offer.
 */
export function held(name: string): Staged {
	let parts: Uint8Array<ArrayBuffer>[] = [];
	let copy: File | undefined;
	const remove = async () => {
		parts = [];
		copy = undefined;
		return undefined;
	};
	return {
		store: {
			write: async (data) => {
				parts.push(data as Uint8Array<ArrayBuffer>);
				return undefined;
			},
			truncate: async (bytes) => {
				const kept: Uint8Array<ArrayBuffer>[] = [];
				let total = 0;
				for (const part of parts) {
					if (total >= bytes) break;
					kept.push(part.subarray(0, bytes - total));
					total += kept.at(-1)?.length ?? 0;
				}
				if (total < bytes) kept.push(new Uint8Array(bytes - total));
				parts = kept;
				return undefined;
			},
			commit: async () => {
				copy = new File(parts, name);
				parts = [];
				return { saved: name };
			},
			discard: remove,
		},
		file: async () => copy ?? { error: "The file is no longer in memory." },
		remove,
	};
}

/** Deletes the copies that no open page holds, such as those of a closed or crashed tab. */
export async function sweep(): Promise<Fault | undefined> {
	const dir = await incoming();
	if ("error" in dir) return dir;
	const ids: string[] = [];
	for await (const id of dir.keys()) ids.push(id);
	const faults = await Promise.all(
		ids.map((id) =>
			done(
				"Deleting an old copy",
				navigator.locks.request(prefix + id, { ifAvailable: true }, (lock) =>
					lock === null ? undefined : dir.removeEntry(id, { recursive: true }),
				),
			),
		),
	);
	return faults.find((fault) => fault !== undefined);
}

/** The bytes that the page may still store in the origin-private file system, when the browser tells it. */
export async function space(): Promise<number | undefined> {
	const estimate = await settle(
		"Reading the storage quota",
		navigator.storage.estimate(),
	);
	if ("error" in estimate || estimate.quota === undefined) return undefined;
	return estimate.quota - (estimate.usage ?? 0);
}
