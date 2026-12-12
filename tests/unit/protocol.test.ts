import assert from "node:assert/strict";
import { test } from "node:test";
import {
	control,
	data,
	limits,
	transferValue,
} from "../../src/core/protocol.ts";

const transfer = "AAAAAAAAAAAAAAAAAAAA_-";

test("valid control messages come back with only their known fields", () => {
	assert.deepEqual(control({ type: "hello", version: 1, role: "sender" }), {
		type: "hello",
		version: 1,
		role: "sender",
	});
	assert.deepEqual(
		control({
			type: "offer",
			name: "a.txt",
			bytes: 0,
			digest: false,
			extra: "x",
		}),
		{ type: "offer", name: "a.txt", bytes: 0, digest: false },
	);
	assert.deepEqual(
		control({
			type: "offer",
			name: "a.txt",
			bytes: 9,
			digest: true,
			transfer,
			message: "Ann: the slides for Monday",
		}),
		{
			type: "offer",
			name: "a.txt",
			bytes: 9,
			digest: true,
			transfer,
			message: "Ann: the slides for Monday",
		},
	);
	assert.deepEqual(control({ type: "resume", transfer, bytes: 7 }), {
		type: "resume",
		transfer,
		bytes: 7,
	});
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
		{ type: "offer", name: "a", bytes: -1, digest: false },
		{ type: "offer", name: "a", bytes: 2 ** 53, digest: false },
		{ type: "offer", name: "a", bytes: Number.NaN, digest: false },
		{ type: "offer", name: 1, bytes: 1, digest: false },
		{
			type: "offer",
			name: "x".repeat(limits.name + 1),
			bytes: 1,
			digest: false,
		},
		{ type: "offer", name: "a", bytes: 1 },
		{ type: "offer", name: "a", bytes: 1, digest: "yes" },
		{ type: "offer", name: "a", bytes: 1, digest: false, transfer: "short" },
		{
			type: "offer",
			name: "a",
			bytes: 1,
			digest: false,
			message: "x".repeat(limits.message + 1),
		},
		{ type: "resume", transfer, bytes: -1 },
		{ type: "resume", transfer: `${transfer}=`, bytes: 1 },
		{ type: "resume", bytes: 1 },
		{ type: "abort", reason: "x".repeat(limits.reason + 1) },
		{ type: "abort" },
		Object.assign(Object.create({ type: "accept" })),
	];
	for (const value of cases)
		assert.equal(control(value), undefined, JSON.stringify(value));
});

test("data channel text messages are parsed and checked", () => {
	assert.deepEqual(data('{"type":"end","bytes":5}'), { type: "end", bytes: 5 });
	assert.deepEqual(
		data('{"type":"done","bytes":5,"complete":false,"digestMatch":false}'),
		{ type: "done", bytes: 5, complete: false, digestMatch: false },
	);
	const digest = "ab".repeat(32);
	assert.deepEqual(data(`{"type":"end","bytes":5,"digest":"${digest}"}`), {
		type: "end",
		bytes: 5,
		digest,
	});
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
		'{"type":"done","bytes":5,"complete":true,"digestMatch":1}',
		'{"type":"hello","version":1,"role":"sender"}',
		'{"type":"end","bytes":5,"digest":"AB"}',
		`{"type":"end","bytes":5,"digest":"${"AB".repeat(32)}"}`,
		`{"type":"ack","bytes":1,"pad":"${"x".repeat(limits.text)}"}`,
	])
		assert.equal(data(text), undefined, text);
});

test("a transfer value has 16 random bytes in base64url and passes the validator", () => {
	const values = new Set(Array.from({ length: 8 }, transferValue));
	assert.equal(values.size, 8);
	for (const value of values) {
		assert.match(value, /^[A-Za-z0-9_-]{22}$/);
		assert.equal(
			control({ type: "resume", transfer: value, bytes: 0 })?.type,
			"resume",
		);
	}
});
