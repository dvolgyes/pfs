import assert from "node:assert/strict";
import { once } from "node:events";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { generate, type Packet, parser } from "mqtt-packet";
import { RelayHub } from "../../src/testing/hub.ts";

const wait = 2000;
const offer = { offer_id: "offer", offer: "description" };

interface Client {
	readonly messages: unknown[];
	send(data: string | Packet): void;
	close(): Promise<void>;
}

async function start(t: TestContext): Promise<RelayHub> {
	const hub = await RelayHub.start();
	t.after(() => hub.close());
	return hub;
}

async function until(check: () => boolean): Promise<void> {
	const deadline = Date.now() + wait;
	while (!check()) {
		assert.ok(Date.now() < deadline, `no change in ${wait} ms`);
		await sleep(5);
	}
}

async function connect(url: string): Promise<Client> {
	const socket = new WebSocket(url, url.includes("/mqtt/") ? ["mqtt"] : []);
	socket.binaryType = "arraybuffer";
	const messages: unknown[] = [];
	const read = parser({ protocolVersion: 4 });
	read.on("packet", (packet: Packet) => messages.push(packet));
	socket.addEventListener("message", ({ data }) => {
		if (typeof data === "string") messages.push(JSON.parse(data));
		else read.parse(Buffer.from(data));
	});
	await once(socket, "open", { signal: AbortSignal.timeout(wait) });
	return {
		messages,
		send: (data) =>
			socket.send(
				typeof data === "string" ? data : new Uint8Array(generate(data)),
			),
		close: async () => {
			socket.close();
			await once(socket, "close", { signal: AbortSignal.timeout(wait) });
		},
	};
}

function announce(client: Client, peer: string, offers: unknown[] = []): void {
	client.send(
		JSON.stringify({
			action: "announce",
			info_hash: "room",
			peer_id: peer,
			offers,
		}),
	);
}

function has(messages: unknown[], key: string): boolean {
	return messages.some((message) => Object.hasOwn(message as object, key));
}

test("the tracker gives an offer to a live peer after an earlier peer disconnects", async (t) => {
	const hub = await start(t);
	const [url = ""] = hub.urls("tracker");
	const departed = await connect(url);
	announce(departed, "old");
	await until(() => departed.messages.length === 1);
	const live = await connect(url);
	announce(live, "live");
	await until(() => live.messages.length === 1);
	await departed.close();
	await until(() => hub.stats(url).open === 1);
	const newcomer = await connect(url);
	announce(newcomer, "new", [offer]);
	await until(() => live.messages.length === 2);
	assert.deepEqual(live.messages[1], {
		action: "announce",
		info_hash: "room",
		peer_id: "new",
		offer: "description",
		offer_id: "offer",
	});
});

test("the tracker gives an answer to the peer that it names", async (t) => {
	const hub = await start(t);
	const [url = ""] = hub.urls("tracker");
	const first = await connect(url);
	announce(first, "first");
	await until(() => first.messages.length === 1);
	const second = await connect(url);
	second.send(
		JSON.stringify({
			action: "announce",
			info_hash: "room",
			peer_id: "second",
			answer: "description",
			offer_id: "offer",
			to_peer_id: "first",
		}),
	);
	await until(() => first.messages.length === 2);
	assert.deepEqual(first.messages[1], {
		action: "announce",
		info_hash: "room",
		peer_id: "second",
		answer: "description",
		offer_id: "offer",
	});
});

test("trackers do not forward offers between separate relay URLs", async (t) => {
	const hub = await start(t);
	const [url = "", other = ""] = hub.urls("tracker");
	const elsewhere = await connect(other);
	announce(elsewhere, "elsewhere");
	await until(() => elsewhere.messages.length === 1);
	const sender = await connect(url);
	announce(sender, "sender", [offer]);
	await until(() => sender.messages.length === 1);
	announce(elsewhere, "elsewhere");
	await until(() => elsewhere.messages.length >= 2);
	assert.equal(elsewhere.messages.length, 2);
	assert.equal(has(elsewhere.messages, "offer"), false);
});

test("a silenced tracker socket passes nothing, and a new socket works", async (t) => {
	const hub = await start(t);
	const [url = ""] = hub.urls("tracker");
	const quiet = await connect(url);
	announce(quiet, "quiet");
	await until(() => quiet.messages.length === 1);
	hub.silence(url);
	announce(quiet, "quiet");
	const fresh = await connect(url);
	announce(fresh, "fresh", [offer]);
	await until(() => fresh.messages.length === 1);
	assert.equal(quiet.messages.length, 1);
	assert.deepEqual(hub.stats(url), { opened: 2, open: 2, received: 2 });
});

test("nostr relays deliver an event only to matching subscribers of the same URL", async (t) => {
	const hub = await start(t);
	const [url = "", other = ""] = hub.urls("nostr");
	const request = (id: string, topic: string) =>
		JSON.stringify(["REQ", id, { kinds: [20000], "#x": [topic] }]);
	const same = await connect(url);
	const unrelated = await connect(url);
	const elsewhere = await connect(other);
	same.send(request("sub", "topic"));
	unrelated.send(request("sub", "other-topic"));
	elsewhere.send(request("sub", "topic"));
	for (const peer of [same, unrelated, elsewhere])
		await until(() => peer.messages.length === 1);
	const event = { id: "event", kind: 20000, tags: [["x", "topic"]] };
	const publisher = await connect(url);
	publisher.send(JSON.stringify(["EVENT", event]));
	await until(() => publisher.messages.length === 1);
	assert.deepEqual(publisher.messages[0], ["OK", "event", true, ""]);
	await until(() => same.messages.length === 2);
	assert.deepEqual(same.messages[1], ["EVENT", "sub", event]);
	for (const peer of [unrelated, elsewhere]) {
		peer.send(request("barrier", "none"));
		await until(() => peer.messages.length >= 2);
		assert.deepEqual(peer.messages, [
			["EOSE", "sub"],
			["EOSE", "barrier"],
		]);
	}
});

test("mqtt relays deliver a message only to subscribers of the same URL", async (t) => {
	const hub = await start(t);
	const [url = "", other = ""] = hub.urls("mqtt");
	const subscribe = (topic: string): Packet => ({
		cmd: "subscribe",
		messageId: 1,
		subscriptions: [{ topic, qos: 0 }],
	});
	const same = await connect(url);
	const unrelated = await connect(url);
	const elsewhere = await connect(other);
	same.send(subscribe("topic"));
	unrelated.send(subscribe("other-topic"));
	elsewhere.send(subscribe("topic"));
	for (const peer of [same, unrelated, elsewhere])
		await until(() => peer.messages.length === 1);
	const publisher = await connect(url);
	publisher.send({
		cmd: "publish",
		topic: "topic",
		payload: "message",
		qos: 0,
		retain: false,
		dup: false,
	});
	await until(() => same.messages.length === 2);
	const delivered = same.messages[1] as Packet;
	assert.equal(delivered.cmd, "publish");
	assert.equal(delivered.cmd === "publish" && delivered.topic, "topic");
	assert.equal(
		delivered.cmd === "publish" && delivered.payload.toString(),
		"message",
	);
	for (const peer of [unrelated, elsewhere]) {
		peer.send({ cmd: "pingreq" });
		await until(() => peer.messages.length >= 2);
		assert.deepEqual(
			(peer.messages as Packet[]).map((packet) => packet.cmd),
			["suback", "pingresp"],
		);
	}
});

test("an mqtt relay accepts a connection request", async (t) => {
	const hub = await start(t);
	const [url = ""] = hub.urls("mqtt");
	const client = await connect(url);
	client.send({
		cmd: "connect",
		protocolId: "MQTT",
		protocolVersion: 4,
		clean: true,
		clientId: "client",
		keepalive: 60,
	});
	await until(() => client.messages.length === 1);
	const reply = client.messages[0] as Packet;
	assert.equal(reply.cmd === "connack" && reply.returnCode, 0);
});

test("the hub closes a socket on a path that is not one of its relays", async (t) => {
	const hub = await start(t);
	const [url = ""] = hub.urls("tracker");
	const socket = new WebSocket(new URL("/tracker/9", url));
	const [event] = await once(socket, "close", {
		signal: AbortSignal.timeout(wait),
	});
	assert.equal((event as CloseEvent).code, 1008);
	assert.throws(() => hub.stats(String(socket.url)), /unknown relay/);
});

test("the hub survives malformed messages", async (t) => {
	const hub = await start(t);
	const [tracker = ""] = hub.urls("tracker");
	const [nostr = ""] = hub.urls("nostr");
	const [mqtt = ""] = hub.urls("mqtt");
	for (const [url, text] of [
		[tracker, "{"],
		[tracker, "null"],
		[nostr, '["EVENT"]'],
		[nostr, '["EVENT",{"id":1}]'],
		[nostr, '["REQ",5]'],
	] as const)
		(await connect(url)).send(text);
	const broken = new WebSocket(mqtt, ["mqtt"]);
	await once(broken, "open", { signal: AbortSignal.timeout(wait) });
	broken.send(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff));
	await once(broken, "close", { signal: AbortSignal.timeout(wait) });
	const client = await connect(tracker);
	announce(client, "peer");
	await until(() => client.messages.length === 1);
});
