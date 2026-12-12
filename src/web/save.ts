/**
 * Where the page stores a received file: the file the user picked in the save dialog, or a copy that a download link
 * then offers, in the origin-private file system, in a page database, or in memory. Fault texts go to the sender too,
 * so they name no local path.
 */

import type { Fault } from "../core/transfer.ts";
import type { Store } from "../p2p/receiver.ts";

/** The save dialog of Chromium browsers; it needs a user activation, so only a click handler may open it. */
export type Picker = (options: {
	suggestedName: string;
}) => Promise<FileSystemFileHandle>;

/** A copy that a download link offers after the commit. */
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

/** The fewest bytes that the page gathers in memory before it writes them. */
const least = 1024 * 1024;

/**
 * Writes the file through a writable stream, `least` bytes or more at a time, because Chromium takes about 1 ms for
 * each write: 64 KiB writes ran at 81 MiB/s and 1 MiB writes at 183 MiB/s.
 */
function store(
	writable: FileSystemWritableFileStream,
	name: string,
	gone: () => Promise<Fault | undefined>,
): Store {
	let pending: Uint8Array<ArrayBuffer>[] = [];
	let waiting = 0;
	const flush = (): Promise<Fault | undefined> => {
		if (waiting === 0) return Promise.resolve(undefined);
		const data = new Uint8Array(waiting);
		let at = 0;
		for (const part of pending) {
			data.set(part, at);
			at += part.length;
		}
		pending = [];
		waiting = 0;
		return done("Writing the file", writable.write(data));
	};
	return {
		write: (data) => {
			pending.push(data as Uint8Array<ArrayBuffer>);
			waiting += data.length;
			return waiting >= least ? flush() : Promise.resolve(undefined);
		},
		truncate: async (bytes) =>
			(await flush()) ?? done("Cutting the file", writable.truncate(bytes)),
		commit: async () =>
			(await flush()) ??
			(await done("Saving the file", writable.close())) ?? { saved: name },
		async discard() {
			pending = [];
			waiting = 0;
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

/**
 * The file sizes for the page database (owner decision, 2026-12-12). Firefox needs about a quarter of the file size in
 * memory while it stores a part (`shelved`), so the page warns above `advised` and refuses above `limit`.
 */
export const shelf = { advised: 512_000_000, limit: 2_000_000_000 } as const;

/**
 * Where the page keeps a received file when it has no save dialog: the origin-private file system; else the page
 * database, as in a private Firefox window; else memory, as when the user blocks site data or in a private Safari
 * window, whose database refuses files.
 */
export type Place = "files" | "database" | "memory";

const probe = "peer-file-send/probe";

/** Finds the place for a received file by asking the browser for each one in turn; the database must store a Blob. */
export async function where(): Promise<Place> {
	const files = await navigator.storage.getDirectory().then(
		() => true,
		() => false,
	);
	if (files) return "files";
	const database = await open(probe).then(
		async (db) => {
			const writing = db.transaction(parts, "readwrite");
			writing.objectStore(parts).put(new Blob([new Uint8Array(1)]), 0);
			const stored = await finished(writing).then(
				() => true,
				() => false,
			);
			db.close();
			await request(indexedDB.deleteDatabase(probe)).catch(() => undefined);
			return stored;
		},
		() => false,
	);
	return database ? "database" : "memory";
}

/** The first `bytes` bytes of `parts`, padded with zeros as a file that is cut beyond its end. */
function cut(
	parts: readonly Uint8Array<ArrayBuffer>[],
	bytes: number,
): Uint8Array<ArrayBuffer>[] {
	const kept: Uint8Array<ArrayBuffer>[] = [];
	let total = 0;
	for (const part of parts) {
		if (total >= bytes) break;
		kept.push(part.subarray(0, bytes - total));
		total += kept.at(-1)?.length ?? 0;
	}
	if (total < bytes) kept.push(new Uint8Array(bytes - total));
	return kept;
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
				parts = cut(parts, bytes);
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

function request<T>(asked: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		asked.onsuccess = () => resolve(asked.result);
		asked.onerror = () => reject(asked.error);
	});
}

function finished(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = transaction.onabort = () =>
			reject(transaction.error ?? new DOMException("Aborted", "AbortError"));
	});
}

const parts = "parts";

/** Opens a page database with one store of parts; a browser that blocks site data throws, which rejects. */
function open(name: string): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const opening = indexedDB.open(name, 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore(parts);
		opening.onsuccess = () => resolve(opening.result);
		opening.onerror = () => reject(opening.error);
	});
}

/**
 * The most parts that a file of a known size gets. Firefox 162 holds the whole download in memory when its Blob
 * joins 9 or more database Blobs, and reads it from disk when it joins 8 or fewer.
 */
const most = 8;

/**
 * Stores the file of `size` bytes as Blob parts in a page database of its own, for a browser that denies the page the
 * origin-private file system, as Firefox does in a private window. Firefox keeps such Blobs on disk, so only the last
 * unstored part stays in memory; a part holds at least `size / most` bytes, so the file has at most `most` parts. A
 * Web Lock marks the database as in use, so that `sweep` in another tab leaves it alone. The commit joins the stored
 * Blobs into one file without reading them, so the download reads from disk; Firefox cannot read a database Blob
 * after its database is deleted, so the database stays until `remove`. When that delete fails, the lock is released
 * all the same, and the next `sweep` deletes the database.
 */
export async function shelved(
	name: string,
	size: number,
): Promise<Staged | Fault> {
	const batch = Math.max(least, Math.ceil(size / most));
	const id = prefix + crypto.randomUUID();
	const release = await hold(id);
	const db = await settle("Opening the page database", open(id));
	if ("error" in db) {
		release();
		return db;
	}
	let pending: Uint8Array<ArrayBuffer>[] = [];
	let waiting = 0;
	const sizes: number[] = [];
	let copy: File | undefined;
	const drop = async (): Promise<Fault | undefined> => {
		db.close();
		const fault = await done(
			"Deleting the copy",
			request(indexedDB.deleteDatabase(id)),
		);
		release();
		return fault;
	};
	const remove = async (): Promise<Fault | undefined> => {
		pending = [];
		waiting = 0;
		copy = undefined;
		return drop();
	};
	const flush = async (): Promise<Fault | undefined> => {
		if (waiting === 0) return undefined;
		const writing = db.transaction(parts, "readwrite");
		writing.objectStore(parts).put(new Blob(pending), sizes.length);
		const fault = await done("Writing the file", finished(writing));
		if (fault) return fault;
		sizes.push(waiting);
		pending = [];
		waiting = 0;
		return undefined;
	};
	const truncate = async (bytes: number): Promise<Fault | undefined> => {
		const stored = sizes.reduce((sum, part) => sum + part, 0);
		if (bytes >= stored) {
			pending = cut(pending, bytes - stored);
			waiting = bytes - stored;
			return undefined;
		}
		pending = [];
		waiting = 0;
		let start = 0;
		let at = 0;
		while (start + (sizes[at] ?? 0) <= bytes) start += sizes[at++] ?? 0;
		const keep = bytes - start;
		let head = new Uint8Array(0);
		if (keep > 0) {
			const reading = db.transaction(parts, "readonly");
			const part = await settle(
				"Reading the copy",
				request(reading.objectStore(parts).get(at)).then((blob: Blob) =>
					blob.slice(0, keep).arrayBuffer(),
				),
			);
			if ("error" in part) return part;
			head = new Uint8Array(part);
		}
		const cutting = db.transaction(parts, "readwrite");
		cutting.objectStore(parts).delete(IDBKeyRange.lowerBound(at));
		const fault = await done("Cutting the file", finished(cutting));
		if (fault) return fault;
		sizes.length = at;
		pending = keep > 0 ? [head] : [];
		waiting = keep;
		return undefined;
	};
	return {
		store: {
			write: (data) => {
				pending.push(data as Uint8Array<ArrayBuffer>);
				waiting += data.length;
				return waiting >= batch ? flush() : Promise.resolve(undefined);
			},
			truncate,
			commit: async () => {
				const fault = await flush();
				if (fault) return fault;
				const reading = db.transaction(parts, "readonly");
				const all = await settle(
					"Reading the copy",
					request(reading.objectStore(parts).getAll()),
				);
				if ("error" in all) return all;
				copy = new File(all as Blob[], name);
				return { saved: name };
			},
			discard: remove,
		},
		file: async () =>
			copy ?? { error: "The copy is no longer in the page database." },
		remove,
	};
}

/** Deletes the copies that no open page holds, such as those of a closed or crashed tab. */
export async function sweep(): Promise<Fault | undefined> {
	const faults = await Promise.all([files(), databases()]);
	return faults.find((fault) => fault !== undefined);
}

async function files(): Promise<Fault | undefined> {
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

async function databases(): Promise<Fault | undefined> {
	const list = await settle(
		"Listing the page databases",
		Promise.resolve().then(() => indexedDB.databases()),
	);
	if ("error" in list) return list;
	const names = list
		.map((entry) => entry.name ?? "")
		.filter((name) => name.startsWith(prefix));
	const faults = await Promise.all(
		names.map((name) =>
			done(
				"Deleting an old copy",
				navigator.locks.request(name, { ifAvailable: true }, (lock) =>
					lock === null ? undefined : request(indexedDB.deleteDatabase(name)),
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
