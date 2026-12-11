import assert from "node:assert/strict";
import { test } from "node:test";
import { check, maxBytes } from "../../src/core/name.ts";
import { shown } from "../../src/core/text.ts";

test("ordinary file names pass unchanged, in NFC", () => {
	for (const name of [
		"a.txt",
		"report (final) v2.pdf",
		"Ünïcödé — 名前.tar",
		"x",
		"a..b",
		"data_2026-12-11.csv",
	])
		assert.deepEqual(check(name), { ok: true, name: name.normalize("NFC") });
	assert.deepEqual(check("é.txt"), { ok: true, name: "é.txt" });
});

test("names that choose a location, hide, or confuse a shell or file system are refused", () => {
	for (const name of [
		"",
		".",
		"..",
		"../x",
		"/x",
		"a/b",
		"a\\b",
		"C:x",
		"a\u0000b",
		"a\nb",
		"\u001b[31mred",
		"a‮b.txt",
		".bashrc",
		"-rf",
		"a.txt ",
		"a.txt.",
		" a",
		"CON",
		"nul.txt",
		"com1.log",
		"a*b",
		"a?b",
		"a|b",
		"a<b>",
		'a"b',
		"x".repeat(maxBytes + 1),
		"é".repeat(maxBytes / 2 + 1),
	]) {
		const result = check(name);
		assert.equal(result.ok, false, JSON.stringify(name));
		if (!result.ok) assert.ok(result.error.length > 0);
	}
});

test("the longest accepted name leaves room for the .part suffix", () => {
	assert.ok(maxBytes + ".part".length <= 255);
	assert.equal(check("x".repeat(maxBytes)).ok, true);
});

test("shown text has no control, format or separator characters, and a length limit", () => {
	assert.equal(shown("Ann", 10), "Ann");
	assert.equal(shown("\u001b[2J\u001b]0;x\u0007ok", 64), "�[2J�]0;x�ok");
	assert.equal(shown("a‮b​c\r\nd", 64), "a�b�c��d");
	assert.equal(shown("<b>x</b>", 64), "<b>x</b>");
	assert.equal(shown("a\ud800b", 64), "a�b");
	assert.equal(shown("abcdef", 4), "abc…");
	assert.equal(shown("😀😀😀", 2), "😀…");
});
