import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { native } from "../../src/cli/hash.ts";
import { block, chain, sha256 } from "../../src/core/digest.ts";

function bytes(length: number, seed = 1): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(length);
	for (let index = 0; index < length; index++)
		data[index] = (index * 31 + seed) & 255;
	return data;
}

/** The definition in ADR 0003, computed with node:crypto. */
function reference(data: Uint8Array): string {
	const hash = (part: Uint8Array) => createHash("sha256").update(part).digest();
	let value = hash(new TextEncoder().encode("peer-file-send|chain|v1"));
	let offset = 0;
	for (; offset + block <= data.length; offset += block)
		value = hash(Buffer.concat([value, data.subarray(offset, offset + block)]));
	return hash(Buffer.concat([value, data.subarray(offset)])).toString("hex");
}

async function fold(data: Uint8Array, sizes: number[]): Promise<string> {
	const sum = chain(sha256);
	let offset = 0;
	for (const size of sizes) {
		await sum.add(data.subarray(offset, offset + size));
		offset += size;
	}
	await sum.add(data.subarray(offset));
	return sum.value();
}

test("the chained digest follows file positions, not message sizes", async () => {
	const data = bytes(2 * block + 1234);
	const expected = reference(data);
	assert.equal(block, 65536);
	assert.equal(await fold(data, []), expected);
	assert.equal(await fold(data, Array(40).fill(65536)), expected);
	assert.equal(await fold(data, [1, block, 7, block - 8]), expected);
	assert.equal(await fold(new Uint8Array(0), []), reference(new Uint8Array(0)));
	assert.notEqual(await fold(bytes(block, 2), []), reference(bytes(block, 1)));
});

test("reading the value leaves the chain able to continue", async () => {
	const data = bytes(block + 10);
	const sum = chain(sha256);
	await sum.add(data.subarray(0, block + 5));
	assert.equal(await sum.value(), reference(data.subarray(0, block + 5)));
	await sum.add(data.subarray(block + 5));
	assert.equal(await sum.value(), reference(data));
	assert.equal(sum.bytes, data.length);
});

test("the CLI hash gives the same chain value as the page hash", async () => {
	const data = bytes(3 * block + 99);
	const sums = [chain(native), chain(sha256)];
	for (const sum of sums) {
		await sum.add(data.subarray(0, block + 5));
		await sum.add(data.subarray(block + 5));
	}
	const [cli, page] = await Promise.all(sums.map((sum) => sum.value()));
	assert.equal(cli, reference(data));
	assert.equal(cli, page);
});

test("a caller cannot change hashed data by changing its buffer after add", async () => {
	const data = bytes(100);
	const sum = chain(sha256);
	const piece = data.slice();
	await sum.add(piece);
	piece.fill(0);
	assert.equal(await sum.value(), reference(data));
});
