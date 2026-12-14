import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { backends } from "../../src/cli/backend.ts";
import { create } from "../../src/core/id.ts";
import type { Control, Role } from "../../src/core/protocol.ts";
import { type Kind, kinds, type Relays } from "../../src/p2p/config.ts";
import { open, type Peer, type Session } from "../../src/p2p/session.ts";
import { RelayHub } from "../../src/testing/hub.ts";

const wait = 20_000;
const offer: Control = {
	type: "offer",
	name: "a.txt",
	bytes: 1,
	digest: false,
};
const polyfill = await backends["webrtc-node"]();

interface Side {
	readonly session: Session;
	readonly paired: Peer[];
	readonly lost: Peer[];
	readonly messages: Control[];
	readonly problems: string[];
}

async function start(t: TestContext): Promise<RelayHub> {
	const hub = await RelayHub.start();
	t.after(() => hub.close());
	return hub;
}

function relays(hub: RelayHub, only: readonly Kind[] = kinds): Relays {
	return {
		tracker: only.includes("tracker") ? hub.urls("tracker") : [],
		nostr: only.includes("nostr") ? hub.urls("nostr") : [],
		mqtt: only.includes("mqtt") ? hub.urls("mqtt") : [],
	};
}

async function join(
	t: TestContext,
	id: string,
	role: Role,
	list: Relays,
): Promise<Side> {
	const side = {
		paired: [] as Peer[],
		lost: [] as Peer[],
		messages: [] as Control[],
		problems: [] as string[],
	};
	const session = await open({
		id,
		role,
		relays: list,
		stun: [],
		polyfill,
		handlers: {
			paired: (peer) => {
				side.paired.push(peer);
				if (role === "sender") peer.send(offer);
			},
			lost: (peer) => side.lost.push(peer),
			control: (_, message) => side.messages.push(message),
			problem: (text) => side.problems.push(text),
		},
	});
	t.after(() => session.leave());
	return { ...side, session };
}

async function until(check: () => boolean, ms = wait): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		assert.ok(Date.now() < deadline, `no change in ${ms} ms`);
		await sleep(20);
	}
}

function sockets(hub: RelayHub, list: Relays): number {
	return kinds
		.flatMap((kind) => list[kind])
		.reduce((sum, url) => sum + hub.stats(url).open, 0);
}

for (const only of [["tracker"], ["nostr"], ["mqtt"], kinds] as const) {
	test(`a sender and a receiver pair through ${only.join(" + ")} and close every socket on leave`, async (t) => {
		const hub = await start(t);
		const list = relays(hub, only);
		const id = await create(64);
		const sender = await join(t, id, "sender", list);
		const receiver = await join(t, id, "receiver", list);
		await until(
			() => sender.paired.length === 1 && receiver.paired.length === 1,
		);
		assert.deepEqual(receiver.messages, [offer]);
		await receiver.session.leave();
		await sender.session.leave();
		await until(() => sockets(hub, list) === 0, 5000);
		assert.deepEqual([...sender.problems, ...receiver.problems], []);
	});
}

test("peers with different IDs do not pair", async (t) => {
	const hub = await start(t);
	const list = relays(hub);
	const sender = await join(t, await create(64), "sender", list);
	const receiver = await join(t, await create(64), "receiver", list);
	await sleep(5000);
	assert.equal(sender.paired.length + receiver.paired.length, 0);
});

test("a second receiver gets busy and no partner", async (t) => {
	const hub = await start(t);
	const list = relays(hub, ["nostr"]);
	const id = await create(64);
	const sender = await join(t, id, "sender", list);
	const first = await join(t, id, "receiver", list);
	await until(() => first.paired.length === 1 && sender.paired.length === 1);
	const second = await join(t, id, "receiver", list);
	await until(() => second.problems.length === 1);
	await sleep(3500);
	assert.equal(second.problems.length, 1);
	assert.match(second.problems[0] ?? "", /another receiver/i);
	assert.equal(second.paired.length, 0);
	assert.equal(sender.paired.length, 1);
	assert.deepEqual(first.problems, []);
});

test("two senders report the role conflict and do not pair", async (t) => {
	const hub = await start(t);
	const list = relays(hub, ["nostr"]);
	const id = await create(64);
	const one = await join(t, id, "sender", list);
	const two = await join(t, id, "sender", list);
	await until(() => one.problems.length === 1 && two.problems.length === 1);
	for (const side of [one, two]) {
		assert.match(side.problems[0] ?? "", /both peers are senders/i);
		assert.equal(side.paired.length, 0);
	}
});

test("the sender sees the receiver leave", async (t) => {
	const hub = await start(t);
	const list = relays(hub, ["nostr"]);
	const id = await create(64);
	const sender = await join(t, id, "sender", list);
	const receiver = await join(t, id, "receiver", list);
	await until(() => sender.paired.length === 1);
	await receiver.session.leave();
	await until(() => sender.lost.length === 1);
	assert.equal(sender.lost[0], sender.paired[0]);
});

/** Runs tests/e2e/peer.ts as a child process, which has relay sockets of its own. */
function child(id: string, list: Relays) {
	const script = fileURLToPath(new URL("./peer.js", import.meta.url));
	const process_ = spawn(
		process.execPath,
		[script, JSON.stringify({ id, role: "receiver", relays: list })],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const lines: string[] = [];
	process_.stdout.setEncoding("utf8").on("data", (text: string) => {
		lines.push(...text.split("\n").filter(Boolean));
	});
	const exit = once(process_, "exit").then(([code]) => `exit ${code}`);
	return { process: process_, lines, exit };
}

test("a peer process exits by itself after leave", async (t) => {
	const hub = await start(t);
	const list = relays(hub);
	const id = await create(64);
	const sender = await join(t, id, "sender", list);
	const peer = child(id, list);
	await until(() => sender.paired.length === 1);
	const outcome = await Promise.race([peer.exit, sleep(wait, "running")]);
	if (outcome === "running") peer.process.kill();
	assert.equal(outcome, "exit 0");
	assert.deepEqual(peer.lines, ["paired", "left"]);
});

test("a sender whose relay sockets went silent pairs after a rejoin", async (t) => {
	const hub = await start(t);
	const list = relays(hub, ["tracker", "nostr"]);
	const id = await create(64);
	const sender = await join(t, id, "sender", list);
	await sleep(1000);
	for (const url of [...list.tracker, ...list.nostr]) hub.silence(url);
	const peer = child(id, list);
	t.after(() => peer.process.kill());
	await until(() => sender.paired.length === 1, 30_000);
	assert.equal(
		await Promise.race([peer.exit, sleep(wait, "running")]),
		"exit 0",
	);
});
