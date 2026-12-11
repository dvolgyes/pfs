import assert from "node:assert/strict";
import { test } from "node:test";
import { create, minWords, read } from "../../src/core/phrase.ts";
import { words } from "../../src/vendor/bip39.ts";

const four = ["abandon", "ability", "able", "about"];

test("a created phrase has list words and reads back exactly", () => {
	assert.equal(minWords, 4);
	for (const count of [4, 6]) {
		const seen = new Set<string>();
		for (let index = 0; index < 25; index++) {
			const text = create(count);
			const parts = text.split(" ");
			assert.equal(parts.length, count);
			for (const word of parts) assert.ok(words.includes(word), word);
			assert.deepEqual(read(text), { ok: true, words: parts });
			seen.add(text);
		}
		assert.equal(seen.size, 25);
	}
	assert.equal(create().split(" ").length, 4);
	assert.throws(() => create(3));
});

test("the reader ignores case, accents, punctuation and missing or extra separators", () => {
	const same = [
		"abandon ability able about",
		"  Abandon\tABILITY - able \n about ",
		"ABANDON, ability; able... about!",
		"abandon-ability-able-about",
		"abandonability able about",
		"abandonabilityableabout",
		"ａｂａｎｄｏｎ ability áble about",
		"aban don ability able about",
	];
	for (const text of same)
		assert.deepEqual(read(text), { ok: true, words: four }, text);
});

test("the reader corrects small typos", () => {
	const same = [
		"abandn ability able about",
		"abandon abilty albe about",
		"abandon ability able aboot",
		"abandonn abiliti able abuot",
		"abandnabiltyableaboot",
	];
	for (const text of same)
		assert.deepEqual(read(text), { ok: true, words: four }, text);
});

test("a joined word and its two parts follow the separators", () => {
	assert.deepEqual(read("car pet able about"), {
		ok: true,
		words: ["car", "pet", "able", "about"],
	});
	assert.deepEqual(read("carpet able about abandon"), {
		ok: true,
		words: ["carpet", "able", "about", "abandon"],
	});
});

test("the reader refuses unreadable, ambiguous, short and long input", () => {
	const refused = [
		"",
		" \n,.",
		"abandon ability able",
		"xqzvw xqzvw xqzvw xqzvw",
		"abandon ability able about qqqqqqqq",
		"qattle ability able about",
		"abandon ability abl about",
		Array(25).fill("able").join(" "),
		"a".repeat(1000),
	];
	for (const text of refused) {
		const result = read(text);
		assert.equal(result.ok, false, text.slice(0, 40));
		assert.ok(!result.ok && result.error.length > 0);
	}
});
