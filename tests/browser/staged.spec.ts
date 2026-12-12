import { expect, test } from "@playwright/test";
import type { Store } from "../../src/p2p/receiver.ts";

test("the file copy keeps the bytes across writes, cuts them on a resume, and pads them as a file does", async ({
	page,
}) => {
	await page.goto("/");
	const results = await page.evaluate(async () => {
		const path = "/src/web/save.js";
		const { staged } = await import(path);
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
		const chunks = async (store: Store, from: number, length: number) => {
			for (let at = 0; at < length; at += 65536)
				await store.write(run(from + at, Math.min(65536, length - at)));
		};
		const cases: [string, (store: Store) => Promise<unknown>, Uint8Array][] = [
			[
				"many small writes",
				(store) => chunks(store, 0, 3_000_123),
				run(0, 3_000_123),
			],
			[
				"cut inside the written bytes",
				async (store) => {
					await chunks(store, 0, 2_500_000);
					await store.truncate(1_000_000);
					await store.write(run(5, 10));
				},
				join(run(0, 1_000_000), run(5, 10)),
			],
			[
				"cut inside the last bytes",
				async (store) => {
					await chunks(store, 0, 1_200_000);
					await store.truncate(1_150_000);
					await store.write(run(9, 4));
				},
				join(run(0, 1_150_000), run(9, 4)),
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
			const copy = await staged("a.bin");
			if ("error" in copy) return { [label]: copy.error };
			await steps(copy.store);
			const saved = await copy.store.commit();
			const file = await copy.file();
			const bytes = new Uint8Array(await file.arrayBuffer());
			out[label] = {
				saved,
				same:
					bytes.length === expected.length &&
					bytes.every((byte, i) => byte === expected[i]),
			};
			await copy.remove();
		}
		return out;
	});
	for (const label of [
		"many small writes",
		"cut inside the written bytes",
		"cut inside the last bytes",
		"cut beyond the end",
	])
		expect(results[label], label).toEqual({
			saved: { saved: "a.bin" },
			same: true,
		});
});
