import assert from "node:assert/strict";
import { test } from "node:test";
import { keep, key, saved, storage } from "../../src/web/prefs.ts";

function local(get: () => Storage): void {
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		get,
	});
}

function memory(): Storage {
	const items = new Map<string, string>();
	return {
		get length() {
			return items.size;
		},
		clear: () => items.clear(),
		getItem: (name) => items.get(name) ?? null,
		key: (index) => [...items.keys()][index] ?? null,
		removeItem: (name) => void items.delete(name),
		setItem: (name, value) => void items.set(name, String(value)),
	};
}

test("each app reads and writes only its own saved choices", () => {
	const shared = memory();
	local(() => shared);
	const one = storage("peer-file-send");
	const two = storage("peerjet");
	shared.setItem("peer-file-send.theme", "dark");
	keep(one, "words");
	keep(two, "64");
	assert.equal(saved(one), "dark");
	assert.equal(saved(two), "system");
	assert.equal(key(one), "words");
	assert.equal(key(two), "64");
	assert.equal(shared.getItem("peer-file-send.key"), "words");
	assert.equal(shared.getItem("peerjet.key"), "64");
});

test("blocked storage gives no store, and the defaults apply", () => {
	local(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	const store = storage("peer-file-send");
	assert.equal(store, undefined);
	assert.equal(saved(store), "system");
	assert.equal(key(store), "128");
});
