import assert from "node:assert/strict";
import { test } from "node:test";
import { control, data, limits } from "../../src/core/protocol.ts";

test("valid control messages come back with only their known fields", () => {
	assert.deepEqual(control({ type: "hello", version: 1, role: "sender" }), {
		type: "hello",
		version: 1,
		role: "sender",
	});
	assert.deepEqual(
		control({ type: "offer", name: "a.txt", bytes: 0, extra: "x" }),
		{ type: "offer", name: "a.txt", bytes: 0 },
	);
	for (const type of ["accept", "refuse", "busy"])
		assert.deepEqual(control({ type, junk: 1 }), { type });
	assert.deepEqual(control({ type: "abort", reason: "stop" }), {
		type: "abort",
		reason: "stop",
	});
});

test("invalid control messages are refused", () => {
	const cases: unknown[] = [
		null,
		"hello",
		[],
		{},
		{ type: "unknown" },
		{ type: "hello", version: 1, role: "admin" },
		{ type: "hello", version: "1", role: "sender" },
		{ type: "hello", version: 1.5, role: "sender" },
		{ type: "offer", name: "a", bytes: -1 },
		{ type: "offer", name: "a", bytes: 2 ** 53 },
		{ type: "offer", name: "a", bytes: Number.NaN },
		{ type: "offer", name: 1, bytes: 1 },
		{ type: "offer", name: "x".repeat(limits.name + 1), bytes: 1 },
		{ type: "abort", reason: "x".repeat(limits.reason + 1) },
		{ type: "abort" },
		Object.assign(Object.create({ type: "accept" })),
	];
	for (const value of cases)
		assert.equal(control(value), undefined, JSON.stringify(value));
});

test("data channel text messages are parsed and checked", () => {
	assert.deepEqual(data('{"type":"end","bytes":5}'), { type: "end", bytes: 5 });
	assert.deepEqual(data('{"type":"ack","bytes":0}'), { type: "ack", bytes: 0 });
	assert.deepEqual(data('{"type":"done","bytes":5,"complete":true}'), {
		type: "done",
		bytes: 5,
		complete: true,
	});
	for (const text of [
		"",
		"{",
		"null",
		'{"type":"end"}',
		'{"type":"done","bytes":5}',
		'{"type":"done","bytes":5,"complete":"yes"}',
		'{"type":"hello","version":1,"role":"sender"}',
		`{"type":"ack","bytes":1,"pad":"${"x".repeat(limits.text)}"}`,
	])
		assert.equal(data(text), undefined, text);
});
