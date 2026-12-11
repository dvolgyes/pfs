import assert from "node:assert/strict";
import { test } from "node:test";
import { create, minWords, read } from "../../src/core/phrase.ts";
import { words } from "../../src/core/words.ts";
import { words as bip39 } from "../../src/vendor/bip39.ts";

const four = ["abandon", "ability", "able", "about"];

function distance(a: string, b: string): number {
	const d = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : i)),
	);
	for (let i = 1; i <= a.length; i++)
		for (let j = 1; j <= b.length; j++) {
			const row = d[i] ?? [];
			const up = d[i - 1] ?? [];
			row[j] = Math.min(
				(up[j] ?? 0) + 1,
				(row[j - 1] ?? 0) + 1,
				(up[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				row[j] = Math.min(row[j] ?? 0, (d[i - 2]?.[j - 2] ?? 0) + 1);
		}
	return d[a.length]?.[b.length] ?? 0;
}

test("the list has BIP39 words, no two within one typo, and no word made of two others", () => {
	assert.equal(words.length, 1662);
	const all = new Set(bip39);
	const kept = new Set(words);
	assert.equal(kept.size, words.length);
	for (const word of words) assert.ok(all.has(word), word);
	const counts = words.map((word) => {
		const count = new Array<number>(26).fill(0);
		for (const char of word) {
			const k = char.charCodeAt(0) - 97;
			count[k] = (count[k] ?? 0) + 1;
		}
		return count;
	});
	for (const [i, a] of words.entries())
		for (let j = i + 1; j < words.length; j++) {
			const b = words[j] ?? "";
			let apart = 0;
			for (let k = 0; k < 26; k++)
				apart += Math.abs((counts[i]?.[k] ?? 0) - (counts[j]?.[k] ?? 0));
			if (apart <= 2) assert.ok(distance(a, b) > 1, `${a} ${b}`);
		}
	for (const word of words)
		for (let i = 1; i < word.length; i++)
			assert.ok(!(kept.has(word.slice(0, i)) && kept.has(word.slice(i))), word);
});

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
		"abandon ability abl about",
	];
	for (const text of same)
		assert.deepEqual(read(text), { ok: true, words: four }, text);
	assert.deepEqual(read("qattle ability able about"), {
		ok: true,
		words: ["battle", ...four.slice(1)],
	});
});

test("the reader refuses a reading that another reading follows within one typo", () => {
	const refused = [
		"drift tenart uncle thumb",
		"ubility drift uncle thumb",
		"ible drift uncle thumb",
	];
	for (const text of refused) assert.equal(read(text).ok, false, text);
	assert.deepEqual(read("drift ten art uncle thumb"), {
		ok: true,
		words: ["drift", "ten", "art", "uncle", "thumb"],
	});
	assert.deepEqual(read("drift tenant uncle thumb"), {
		ok: true,
		words: ["drift", "tenant", "uncle", "thumb"],
	});
});

test("the reader refuses unreadable, ambiguous, short and long input", () => {
	const refused = [
		"",
		" \n,.",
		"abandon ability able",
		"xqzvw xqzvw xqzvw xqzvw",
		"abandon ability able about qqqqqqqq",
		Array(25).fill("able").join(" "),
		"a".repeat(1000),
	];
	for (const text of refused) {
		const result = read(text);
		assert.equal(result.ok, false, text.slice(0, 40));
		assert.ok(!result.ok && result.error.length > 0);
	}
});
