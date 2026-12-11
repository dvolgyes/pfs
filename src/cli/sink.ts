import { link, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../p2p/receiver.ts";
import { attempt, type Failure, failed } from "./fault.ts";

/** File systems without hard links refuse `link` with one of these codes. */
const unlinkable = new Set([
	"EPERM",
	"ENOTSUP",
	"EOPNOTSUPP",
	"ENOSYS",
	"EXDEV",
]);

/**
 * Stores a received file as `NAME.part` in `dir`, created exclusively, and gives it the name `NAME` at commit
 * without replacing an existing file. `name` must have passed the name rule.
 */
export async function store(
	dir: string,
	name: string,
): Promise<Store | Failure> {
	const final = join(dir, name);
	const part = `${final}.part`;
	const taken = await attempt("Checking the file name", () => stat(final));
	if (!failed(taken))
		return {
			code: "EEXIST",
			error: "The receiver already has a file with this name.",
		};
	if (taken.code !== "ENOENT") return taken;
	const handle = await attempt("Creating the file", () => open(part, "wx"));
	if (failed(handle)) return handle;
	let position = 0;
	let closed = false;
	const close = async (): Promise<Failure | undefined> => {
		if (closed) return undefined;
		closed = true;
		const done = await attempt("Closing the file", () => handle.close());
		return failed(done) ? done : undefined;
	};
	const settle = async (): Promise<Failure | undefined> => {
		const linked = await attempt("Naming the file", () => link(part, final));
		if (!failed(linked))
			return attempt("Removing the part file", () => rm(part)).then((gone) =>
				failed(gone) ? gone : undefined,
			);
		if (!unlinkable.has(linked.code)) return linked;
		const claim = await attempt("Naming the file", () => open(final, "wx"));
		if (failed(claim)) return claim;
		await claim.close();
		const moved = await attempt("Naming the file", () => rename(part, final));
		return failed(moved) ? moved : undefined;
	};
	return {
		async write(data) {
			let done = 0;
			while (done < data.length) {
				const wrote = await attempt("Writing the file", () =>
					handle.write(data, done, data.length - done, position),
				);
				if (failed(wrote)) return wrote;
				done += wrote.bytesWritten;
				position += wrote.bytesWritten;
			}
			return undefined;
		},
		async truncate(bytes) {
			const cut = await attempt("Cutting the file", () =>
				handle.truncate(bytes),
			);
			if (failed(cut)) return cut;
			position = bytes;
			return undefined;
		},
		async commit() {
			const synced = await attempt("Writing the file", () => handle.sync());
			if (failed(synced)) return synced;
			const fault = (await close()) ?? (await settle());
			return fault ?? { saved: final };
		},
		async discard() {
			const shut = await close();
			const gone = await attempt("Removing the part file", () =>
				rm(part, { force: true }),
			);
			return failed(gone) ? gone : shut;
		},
	};
}
