import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
	create,
	fromLink,
	group,
	link,
	parse,
	roomName,
} from "../../src/core/id.ts";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encode(bytes: Uint8Array): string {
	const check = createHash("sha256")
		.update("peer-file-send|id-check|v1")
		.update(bytes)
		.digest();
	let bits = 0n;
	for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
	bits =
		(bits << 12n) | BigInt(((check[0] ?? 0) << 4) | ((check[1] ?? 0) >> 4));
	let text = "";
	for (let index = 27; index >= 0; index--)
		text += alphabet[Number((bits >> BigInt(index * 5)) & 31n)];
	return text;
}

const zero = encode(new Uint8Array(16));

test("a created ID is 28 alphabet characters and parses back", async () => {
	const ids = new Set<string>();
	for (let index = 0; index < 50; index++) {
		const id = await create();
		assert.match(id, /^[0-9A-HJKMNP-TV-Z]{28}$/);
		const parsed = await parse(id);
		assert.deepEqual(parsed, { ok: true, id });
		ids.add(id);
	}
	assert.equal(ids.size, 50);
});

test("the check bits follow ADR 0002", async () => {
	const parsed = await parse(zero);
	assert.equal(parsed.ok, true);
	assert.equal(zero.slice(0, 25), "0".repeat(25));
});

test("the reader accepts groups, lower case, white space and look-alike letters", async () => {
	const variants = [
		group(zero),
		zero.toLowerCase(),
		` ${group(zero).replaceAll("-", " ")}\n`,
		zero.replaceAll("0", "O"),
		zero.replaceAll("0", "o"),
	];
	for (const text of variants)
		assert.deepEqual(await parse(text), { ok: true, id: zero }, text);
	const one = encode(Uint8Array.from({ length: 16 }, () => 0x08));
	assert.match(one, /1/);
	for (const letter of ["I", "L", "i", "l"])
		assert.deepEqual(await parse(one.replaceAll("1", letter)), {
			ok: true,
			id: one,
		});
});

test("the reader refuses wrong length, foreign characters and wrong check bits", async () => {
	const last = zero.at(-1) === "0" ? "1" : "0";
	const cases = [
		"",
		zero.slice(1),
		`${zero}0`,
		`${zero.slice(0, 27)}U`,
		`${zero.slice(0, 27)}!`,
		`${zero.slice(0, 27)}${last}`,
		`${zero.slice(0, 26)}\u001b${zero.slice(27)}`,
	];
	for (const text of cases) {
		const parsed = await parse(text);
		assert.equal(parsed.ok, false, JSON.stringify(text));
		assert.ok(!parsed.ok && parsed.error.length > 0);
	}
});

test("group writes seven groups of four", () => {
	assert.match(group(zero), /^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
	assert.equal(group(zero).replaceAll("-", ""), zero);
});

test("the room name is the first 22 base64url characters of the derivation", async () => {
	const expected = createHash("sha256")
		.update("peer-file-send|room|v1|")
		.update(new Uint8Array(16))
		.digest("base64url")
		.slice(0, 22);
	assert.equal(await roomName(zero), expected);
	assert.notEqual(await roomName(await create()), expected);
});

test("a link carries the ID in the fragment and reads back", async () => {
	const base = "https://dvolgyes.github.io/peer-file-send/";
	assert.equal(link(base, zero), `${base}#${zero}`);
	assert.equal(
		link("http://127.0.0.1:8080/index.html#old", zero),
		`http://127.0.0.1:8080/index.html#${zero}`,
	);
	assert.deepEqual(await fromLink(link(base, zero)), { ok: true, id: zero });
	assert.deepEqual(await fromLink(`HTTPS://DVOLGYES.GITHUB.IO/x/#${zero}`), {
		ok: true,
		id: zero,
	});
	assert.deepEqual(await fromLink(group(zero)), { ok: true, id: zero });
	assert.equal((await fromLink(`${base}#${zero.slice(1)}`)).ok, false);
	assert.equal((await fromLink(`${base}?id=${zero}`)).ok, false);
	assert.equal((await fromLink("javascript:alert(1)")).ok, false);
});
