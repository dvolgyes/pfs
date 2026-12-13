import assert from "node:assert/strict";
import { createHash, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import {
	bitsOf,
	create,
	fromBytes,
	fromLink,
	fromPhrase,
	group,
	link,
	parse,
	roomName,
	sizes,
	understand,
} from "../../src/core/id.ts";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const chars = { 32: 9, 64: 16, 96: 22, 128: 28 } as const;

function encode(bytes: Uint8Array): string {
	const length = chars[(bytes.length * 8) as keyof typeof chars];
	const check = length * 5 - bytes.length * 8;
	const hash = createHash("sha256")
		.update("peer-file-send|id-check|v1")
		.update(bytes)
		.digest();
	let bits = 0n;
	for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
	bits =
		(bits << BigInt(check)) |
		(BigInt(hash.readUInt32BE(0)) >> BigInt(32 - check));
	let text = "";
	for (let index = length - 1; index >= 0; index--)
		text += alphabet[Number((bits >> BigInt(index * 5)) & 31n)];
	return text;
}

const zero = encode(new Uint8Array(16));

test("a created ID has the length of its size and parses back", async () => {
	assert.deepEqual(sizes, [64, 128]);
	for (const bits of sizes) {
		const ids = new Set<string>();
		for (let index = 0; index < 30; index++) {
			const id = await create(bits);
			assert.match(id, /^[0-9A-HJKMNP-TV-Z]+$/);
			assert.equal(id.length, chars[bits]);
			assert.equal(bitsOf(id), bits);
			assert.deepEqual(await parse(id), { ok: true, id });
			ids.add(id);
		}
		assert.equal(ids.size, 30);
	}
	assert.equal((await create()).length, 28);
});

test("the check bits follow ADR 0002 for every size", async () => {
	for (const bits of sizes) {
		const id = encode(Uint8Array.from({ length: bits / 8 }, (_, i) => i * 37));
		assert.deepEqual(await parse(id), { ok: true, id });
	}
});

test("the bytes of a derived ID give its canonical form, and only the selected sizes do", async () => {
	for (const bits of sizes) {
		const bytes = Uint8Array.from({ length: bits / 8 }, (_, i) => 255 - i);
		const id = await fromBytes(bytes);
		assert.equal(id, encode(bytes));
		assert.deepEqual(await parse(id), { ok: true, id });
	}
	for (const length of [0, 4, 12, 32])
		await assert.rejects(fromBytes(new Uint8Array(length)), RangeError);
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
	const short = encode(new Uint8Array(8));
	const flip = (id: string) =>
		`${id.slice(0, -1)}${id.at(-1) === "0" ? "1" : "0"}`;
	const cases = [
		"",
		zero.slice(1),
		`${zero}0`,
		"0".repeat(10),
		`${zero.slice(0, 27)}U`,
		`${zero.slice(0, 27)}!`,
		flip(zero),
		flip(short),
		encode(new Uint8Array(4)),
		encode(Uint8Array.from({ length: 12 }, (_, i) => i * 37)),
		`${zero.slice(0, 26)}\u001b${zero.slice(27)}`,
	];
	for (const text of cases) {
		const parsed = await parse(text);
		assert.equal(parsed.ok, false, JSON.stringify(text));
		assert.ok(!parsed.ok && parsed.error.length > 0);
	}
});

test("group writes groups of four", () => {
	assert.match(group(zero), /^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
	assert.equal(group(zero).replaceAll("-", ""), zero);
	assert.match(
		group(encode(new Uint8Array(8))),
		/^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/,
	);
});

test("the room name is a slow PBKDF2 derivation of the ID bytes and size", async () => {
	const expected = pbkdf2Sync(
		new Uint8Array(16),
		"peer-file-send|room|v1|128",
		600_000,
		32,
		"sha256",
	)
		.toString("base64url")
		.slice(0, 22);
	assert.equal(await roomName(zero), expected);
	const prefix = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
	const padded = Uint8Array.from({ length: 16 }, (_, i) => (i < 8 ? i + 1 : 0));
	assert.notEqual(
		await roomName(encode(prefix)),
		await roomName(encode(padded)),
	);
});

test("a phrase gives a 128-bit ID after normalization", async () => {
	const expected = encode(
		pbkdf2Sync(
			"abandon ability able about",
			"peer-file-send|phrase|v1",
			600_000,
			16,
			"sha256",
		),
	);
	const same = [
		"abandon ability able about",
		"  Abandon\tABILITY - able \n about ",
		"ａｂａｎｄｏｎ ability able about",
		"abandonabilty able aboot",
	];
	for (const text of same)
		assert.deepEqual(await fromPhrase(text), { ok: true, id: expected }, text);
	assert.notDeepEqual(await fromPhrase("abandon ability able above"), {
		ok: true,
		id: expected,
	});
	const refused = [" \n", "abandon ability able", "abandon ubility able about"];
	for (const text of refused) {
		const parsed = await fromPhrase(text);
		assert.equal(parsed.ok, false, JSON.stringify(text));
		assert.ok(!parsed.ok && parsed.error.length > 0);
	}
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

test("a link reads also when a chat or mail program changed the text around it", async () => {
	const base = "https://dvolgyes.github.io/peer-file-send/";
	const url = link(base, zero);
	for (const text of [
		`<${url}>`,
		`${url}.`,
		`(${url})`,
		`Here is the file: ${url} thanks`,
		`${base}%23${zero}`,
		`${base}?x=1#${group(zero)}`,
	])
		assert.deepEqual(await fromLink(text), { ok: true, id: zero }, text);
	assert.equal((await fromLink(`${url.slice(0, -1)} X`)).ok, false);
});

test("a link without the code says which part is missing", async () => {
	const missing = {
		ok: false,
		error: "The link has no code. Copy the whole link, with the part after #.",
	};
	for (const text of ["https://example.org/", "http://127.0.0.1:4173/"]) {
		assert.deepEqual(await fromLink(text), missing, text);
		assert.deepEqual(
			await understand(text),
			{ kind: "error", error: missing.error },
			text,
		);
	}
});

test("an entry reads as a code, a link, words or an error", async () => {
	const id = await create(64);
	assert.deepEqual(await understand("  "), { kind: "empty" });
	assert.deepEqual(await understand(group(id)), { kind: "code", id });
	assert.deepEqual(
		await understand(link("https://dvolgyes.github.io/peer-file-send/", id)),
		{ kind: "code", id },
	);
	assert.deepEqual(await understand("Abandon, abilty able about"), {
		kind: "words",
		words: ["abandon", "ability", "able", "about"],
	});
	const typo = await understand(`${group(id).slice(0, -1)}#`);
	assert.equal(typo.kind, "error");
	const nonsense = await understand("qqqq zzzz");
	assert.equal(nonsense.kind, "error");
});
