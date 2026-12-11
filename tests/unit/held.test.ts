import assert from "node:assert/strict";
import { test } from "node:test";
import { held } from "../../src/web/save.ts";

const run = (from: number, length: number) =>
	Uint8Array.from({ length }, (_, i) => (from + i) & 255);

async function content(copy: ReturnType<typeof held>): Promise<number[]> {
	const file = await copy.file();
	assert.ok(!("error" in file));
	return [...new Uint8Array(await file.arrayBuffer())];
}

test("the memory copy holds the written bytes under the offered name", async () => {
	const copy = held("a.bin");
	await copy.store.write(run(0, 5));
	await copy.store.write(run(5, 3));
	assert.deepEqual(await copy.store.commit(), { saved: "a.bin" });
	const file = await copy.file();
	assert.ok(!("error" in file));
	assert.equal(file.name, "a.bin");
	assert.deepEqual(await content(copy), [...run(0, 8)]);
});

test("a resume cuts the memory copy inside a part, then appends", async () => {
	const copy = held("a.bin");
	await copy.store.write(run(0, 5));
	await copy.store.write(run(5, 5));
	assert.equal(await copy.store.truncate(7), undefined);
	await copy.store.write(run(100, 2));
	await copy.store.commit();
	assert.deepEqual(await content(copy), [...run(0, 7), ...run(100, 2)]);
});

test("a cut beyond the end pads the memory copy with zeros, as a file does", async () => {
	const copy = held("a.bin");
	await copy.store.write(run(1, 2));
	await copy.store.truncate(4);
	await copy.store.commit();
	assert.deepEqual(await content(copy), [1, 2, 0, 0]);
});

test("the memory copy is gone after remove and after discard", async () => {
	for (const end of ["remove", "discard"] as const) {
		const copy = held("a.bin");
		await copy.store.write(run(0, 3));
		if (end === "discard") await copy.store.discard();
		else {
			await copy.store.commit();
			await copy.remove();
		}
		assert.ok("error" in (await copy.file()), end);
	}
});
