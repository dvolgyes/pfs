import assert from "node:assert/strict";
import { test } from "node:test";
import {
	count,
	fields,
	isToken,
	member,
	text,
	token,
} from "../../src/core/check.ts";

test("fields takes only plain objects", () => {
	const plain = { a: 1 };
	assert.equal(fields(plain), plain);
	assert.deepEqual(fields(JSON.parse('{"type":"x"}')), { type: "x" });
	for (const [index, value] of [
		null,
		undefined,
		1,
		"x",
		[],
		new Date(0),
		Object.create(null),
		Object.create({ type: "x" }),
	].entries())
		assert.equal(fields(value), undefined, `case ${index}`);
});

test("count takes only safe non-negative integers", () => {
	for (const value of [0, 1, Number.MAX_SAFE_INTEGER])
		assert.equal(count(value), true, String(value));
	for (const value of [
		-1,
		-0.5,
		1.5,
		Number.MAX_SAFE_INTEGER + 1,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"1",
		1n,
		null,
	])
		assert.equal(count(value), false, String(value));
});

test("text takes strings up to the limit, in UTF-16 code units", () => {
	assert.equal(text("", 0), true);
	assert.equal(text("abc", 3), true);
	assert.equal(text("abcd", 3), false);
	assert.equal(text("😀", 1), false);
	assert.equal(text(3, 3), false);
	assert.equal(text(undefined, 3), false);
});

test("member takes only values of the list", () => {
	const list = ["pdf", "png"] as const;
	assert.equal(member(list, "pdf"), true);
	assert.equal(member(list, "jpeg"), false);
	assert.equal(member(list, undefined), false);
});

test("token gives 22 base64url characters, and isToken checks that form", () => {
	const made = new Set(Array.from({ length: 64 }, token));
	assert.equal(made.size, 64);
	for (const value of made) assert.equal(isToken(value), true, value);
	assert.equal(isToken("A".repeat(21)), false);
	assert.equal(isToken("A".repeat(23)), false);
	assert.equal(isToken(`${"A".repeat(21)}+`), false);
	assert.equal(isToken(`${"A".repeat(21)}=`), false);
	assert.equal(isToken(22), false);
});
