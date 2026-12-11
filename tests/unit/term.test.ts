import assert from "node:assert/strict";
import { test } from "node:test";
import { duration, size } from "../../src/cli/term.ts";

test("sizes use whole bytes below 1 KiB and one decimal above", () => {
	assert.equal(size(0), "0 B");
	assert.equal(size(1023), "1023 B");
	assert.equal(size(1024), "1.0 KiB");
	assert.equal(size(1536 * 1024), "1.5 MiB");
	assert.equal(size(3 * 1024 ** 4), "3.0 TiB");
});

test("durations round up to whole seconds and show hours only when needed", () => {
	assert.equal(duration(0.2), "0:01");
	assert.equal(duration(59), "0:59");
	assert.equal(duration(61), "1:01");
	assert.equal(duration(3600), "1:00:00");
	assert.equal(duration(3725), "1:02:05");
});
