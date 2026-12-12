import { expect, test } from "@playwright/test";
import type { Store } from "../../src/p2p/receiver.ts";

/** The page's own database names, as the browser lists them. */
const names = () =>
	indexedDB
		.databases()
		.then((list) =>
			list
				.map((entry) => entry.name ?? "")
				.filter((name) => name.startsWith("peer-file-send/incoming/")),
		);

test.beforeEach(async ({ page }) => {
	await page.goto("/");
});

test("a browser whose database refuses files, as a Safari private window does, gets the memory place", async ({
	page,
}) => {
	const place = await page.evaluate(async () => {
		Object.defineProperty(StorageManager.prototype, "getDirectory", {
			value: async () => {
				throw new DOMException("Unknown error", "UnknownError");
			},
		});
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (
			this: IDBObjectStore,
			value: unknown,
			key?: IDBValidKey,
		) {
			const asked = put.call(this, value, key);
			if (value instanceof Blob) this.transaction.abort();
			return asked;
		};
		const path = "/src/web/save.js";
		const { where } = await import(path);
		return where();
	});
	expect(place).toBe("memory");
});

test("the database copy keeps the bytes across parts, cuts them on a resume, and pads them as a file does", async ({
	page,
}) => {
	const results = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { shelved } = await import(path);
		const run = (from: number, length: number) =>
			Uint8Array.from({ length }, (_, i) => (from + i) & 255);
		const join = (...parts: Uint8Array[]) => {
			const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
			let at = 0;
			for (const part of parts) {
				all.set(part, at);
				at += part.length;
			}
			return all;
		};
		const cases: [string, (store: Store) => Promise<unknown>, Uint8Array][] = [
			[
				"cut inside a stored part",
				async (store) => {
					await store.write(run(0, 700_000));
					await store.write(run(700_000, 700_000));
					await store.write(run(1_400_000, 300_000));
					await store.truncate(1_000_000);
					await store.write(run(5, 10));
				},
				join(run(0, 1_000_000), run(5, 10)),
			],
			[
				"cut inside the bytes not yet stored",
				async (store) => {
					await store.write(run(0, 1_200_000));
					await store.write(run(1_200_000, 300_000));
					await store.truncate(1_350_000);
					await store.write(run(9, 4));
				},
				join(run(0, 1_350_000), run(9, 4)),
			],
			[
				"cut to nothing",
				async (store) => {
					await store.write(run(0, 1_200_000));
					await store.truncate(0);
					await store.write(run(3, 3));
				},
				run(3, 3),
			],
			[
				"cut beyond the end",
				async (store) => {
					await store.write(run(1, 2));
					await store.truncate(4);
				},
				Uint8Array.from([1, 2, 0, 0]),
			],
		];
		const out: Record<string, unknown> = {};
		for (const [label, steps, expected] of cases) {
			const copy = await shelved("a.bin", expected.length);
			if ("error" in copy) return { [label]: copy.error };
			await steps(copy.store);
			const saved = await copy.store.commit();
			const file = await copy.file();
			const bytes = new Uint8Array(await file.arrayBuffer());
			out[label] = {
				saved,
				name: file.name,
				same:
					bytes.length === expected.length &&
					bytes.every((byte, i) => byte === expected[i]),
			};
			await copy.remove();
		}
		return out;
	});
	for (const label of [
		"cut inside a stored part",
		"cut inside the bytes not yet stored",
		"cut to nothing",
		"cut beyond the end",
	])
		expect(results[label], label).toEqual({
			saved: { saved: "a.bin" },
			name: "a.bin",
			same: true,
		});
	expect(await page.evaluate(names)).toEqual([]);
});

test("the database copy is gone after remove and after discard", async ({
	page,
}) => {
	const results = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { shelved } = await import(path);
		const out: Record<string, unknown> = {};
		for (const end of ["remove", "discard"]) {
			const copy = await shelved("a.bin", 2_000_000);
			await copy.store.write(new Uint8Array(2_000_000));
			const listed = (await indexedDB.databases()).length;
			if (end === "discard") await copy.store.discard();
			else {
				await copy.store.commit();
				await copy.remove();
			}
			out[end] = { listed, gone: "error" in (await copy.file()) };
		}
		return out;
	});
	expect(results).toEqual({
		remove: { listed: 1, gone: true },
		discard: { listed: 1, gone: true },
	});
	expect(await page.evaluate(names)).toEqual([]);
});

test("the commit keeps the database for the download, and remove deletes it", async ({
	page,
}) => {
	const result = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { shelved } = await import(path);
		const ours = async () =>
			(await indexedDB.databases()).filter((entry) =>
				entry.name?.startsWith("peer-file-send/incoming/"),
			).length;
		const copy = await shelved("a.bin", 2_500_000);
		const data = Uint8Array.from({ length: 2_500_000 }, (_, i) => i & 255);
		await copy.store.write(data);
		const saved = await copy.store.commit();
		const kept = await ours();
		const file = await copy.file();
		const bytes = new Uint8Array(await file.arrayBuffer());
		const same =
			bytes.length === data.length &&
			bytes.every((byte, i) => byte === data[i]);
		await copy.remove();
		return { saved, kept, same, left: await ours() };
	});
	expect(result).toEqual({
		saved: { saved: "a.bin" },
		kept: 1,
		same: true,
		left: 0,
	});
});

test("a file of many megabytes takes at most 8 parts and keeps the bytes in order", async ({
	page,
}) => {
	const result = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { shelved } = await import(path);
		const length = 21_000_123;
		const copy = await shelved("a.bin", length);
		const data = Uint8Array.from(
			{ length },
			(_, i) => (i * 7 + (i >> 16)) & 255,
		);
		for (let at = 0; at < length; at += 1_000_000)
			await copy.store.write(data.slice(at, at + 1_000_000));
		const saved = await copy.store.commit();
		const [entry] = (await indexedDB.databases()).filter((one) =>
			one.name?.startsWith("peer-file-send/incoming/"),
		);
		const records = await new Promise<number>((done) => {
			const opening = indexedDB.open(entry?.name ?? "");
			opening.onsuccess = () => {
				const counting = opening.result
					.transaction("parts")
					.objectStore("parts")
					.count();
				counting.onsuccess = () => {
					opening.result.close();
					done(counting.result);
				};
			};
		});
		const file = await copy.file();
		const bytes = new Uint8Array(await file.arrayBuffer());
		const same =
			bytes.length === length && bytes.every((byte, i) => byte === data[i]);
		await copy.remove();
		return { saved, records, same };
	});
	expect(result.saved).toEqual({ saved: "a.bin" });
	expect(result.records).toBeLessThanOrEqual(8);
	expect(result.same).toBe(true);
	expect(await page.evaluate(names)).toEqual([]);
});

test("sweep deletes the database copies that no open page holds, and keeps held ones", async ({
	page,
}) => {
	const kept = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { shelved, sweep } = await import(path);
		const held = await shelved("a.bin", 10);
		await held.store.write(new Uint8Array(10));
		await new Promise((done) => {
			const open = indexedDB.open(
				`peer-file-send/incoming/${crypto.randomUUID()}`,
			);
			open.onsuccess = () => {
				open.result.close();
				done(undefined);
			};
		});
		const before = (await indexedDB.databases()).length;
		await sweep();
		const after = (await indexedDB.databases()).length;
		await held.remove();
		return { before, after };
	});
	expect(kept).toEqual({ before: 2, after: 1 });
	expect(await page.evaluate(names)).toEqual([]);
});
