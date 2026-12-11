import assert from "node:assert/strict";
import { test } from "node:test";
import {
	defaults,
	parseRelays,
	parseStun,
	rtcConfig,
} from "../../src/p2p/config.ts";

test("no relay entries give the public defaults", () => {
	assert.deepEqual(parseRelays([]), { ok: true, value: defaults });
	for (const kind of ["tracker", "nostr", "mqtt"] as const)
		assert.ok(defaults[kind].length > 0);
});

test("relay entries replace every default and keep their order without duplicates", () => {
	assert.deepEqual(
		parseRelays([
			"nostr=wss://relay.example/",
			"nostr=wss://two.example",
			"nostr=wss://relay.example/",
			"mqtt=ws://127.0.0.1:9000/mqtt/0",
		]),
		{
			ok: true,
			value: {
				tracker: [],
				nostr: ["wss://relay.example/", "wss://two.example"],
				mqtt: ["ws://127.0.0.1:9000/mqtt/0"],
			},
		},
	);
	assert.deepEqual(
		parseRelays(["tracker=ws://localhost:1/x", "nostr=ws://[::1]:2/"]),
		{
			ok: true,
			value: {
				tracker: ["ws://localhost:1/x"],
				nostr: ["ws://[::1]:2/"],
				mqtt: [],
			},
		},
	);
});

test("bad relay entries are refused with a message", () => {
	const cases = [
		["wss://relay.example"],
		["irc=wss://relay.example"],
		["nostr=https://relay.example"],
		["nostr=ws://relay.example"],
		["nostr=ws://127.0.0.2.example/"],
		["nostr=wss://user:pw@relay.example"],
		["nostr=wss://relay.example/?a=1"],
		["nostr=wss://relay.example/#x"],
		["nostr=not a url"],
		["nostr=wss://a.example", "mqtt=wss://a.example"],
		Array.from({ length: 9 }, (_, index) => `mqtt=wss://m${index}.example`),
	];
	for (const entries of cases) {
		const result = parseRelays(entries);
		assert.equal(result.ok, false, entries.join(" "));
		assert.ok(!result.ok && result.error.length > 0);
	}
});

test("STUN lists follow the opentrick rules", () => {
	const fallback = parseStun(undefined);
	assert.ok(fallback.ok && fallback.value.length === 2);
	assert.deepEqual(parseStun("none"), { ok: true, value: [] });
	assert.deepEqual(parseStun("stun:a.example:3478, stuns:[::1]"), {
		ok: true,
		value: ["stun:a.example:3478", "stuns:[::1]"],
	});
	for (const value of [
		"turn:a.example",
		"stun:a.example:0",
		"stun:a.example:70000",
		"http://a.example",
		Array.from({ length: 9 }, (_, index) => `stun:s${index}.example`).join(","),
	])
		assert.equal(parseStun(value).ok, false, value);
});

test("an empty STUN list gives an empty server list, not an absent one", () => {
	assert.deepEqual(rtcConfig([]), { iceServers: [] });
	assert.deepEqual(rtcConfig(["stun:a.example"]), {
		iceServers: [{ urls: ["stun:a.example"] }],
	});
});
