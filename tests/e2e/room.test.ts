import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { backends } from "../../src/cli/backend.ts";
import { create } from "../../src/core/id.ts";
import { kinds, type Relays } from "../../src/p2p/config.ts";
import {
	createIdentity,
	type Identity,
	join,
	type Room,
} from "../../src/p2p/room.ts";
import { RelayHub } from "../../src/testing/hub.ts";

const wait = 20_000;
const polyfill = await backends["webrtc-node"]();

interface Note {
	readonly to: string;
}

interface Member {
	readonly room: Room<Note>;
	readonly joined: Set<string>;
	readonly users: Map<string, string>;
	readonly messages: { from: string; data: unknown }[];
	readonly problems: string[];
}

async function start(t: TestContext): Promise<Relays> {
	const hub = await RelayHub.start();
	t.after(() => hub.close());
	return {
		tracker: hub.urls("tracker"),
		nostr: hub.urls("nostr"),
		mqtt: hub.urls("mqtt"),
	};
}

async function member(
	t: TestContext,
	id: string,
	app: string,
	relays: Relays,
	identity?: Identity,
): Promise<Member> {
	const joined = new Set<string>();
	const users = new Map<string, string>();
	const messages: Member["messages"] = [];
	const problems: string[] = [];
	const room = await join<Note>({
		id,
		app,
		relays,
		stun: [],
		polyfill,
		limit: 8192,
		...(identity ? { identity } : {}),
		events: {
			join: (peer, user) => {
				joined.add(peer);
				users.set(peer, user);
			},
			leave: (peer) => joined.delete(peer),
			message: (from, data) => messages.push({ from, data }),
			problem: (text) => problems.push(text),
		},
	});
	t.after(() => room.leave());
	return { room, joined, users, messages, problems };
}

async function until(check: () => boolean, ms = wait): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		assert.ok(Date.now() < deadline, `no change in ${ms} ms`);
		await sleep(20);
	}
}

test("one room member reaches each of three others on its own link", async (t) => {
	const relays = await start(t);
	const id = await create(64);
	const hub = await member(t, id, "test/app", relays);
	const others = await Promise.all(
		[1, 2, 3].map(() => member(t, id, "test/app", relays)),
	);
	await until(() => hub.joined.size === 3);
	for (const peer of hub.joined) {
		const link = hub.room.link(peer);
		assert.ok(link);
		assert.equal(link.connection.connectionState, "connected");
		await link.send({ to: peer });
	}
	await until(() => others.every((other) => other.messages.length === 1));
	const senders = new Set(others.map((other) => other.messages[0]?.from));
	assert.equal(senders.size, 1);
	const targets = others.map(
		(other) => (other.messages[0]?.data as Note | undefined)?.to,
	);
	assert.deepEqual(new Set(targets), hub.joined);
	assert.deepEqual(
		others.flatMap((other) => other.problems),
		[],
	);
});

test("members of different applications with the same ID never meet", async (t) => {
	const relays = await start(t);
	const id = await create(64);
	const one = await member(t, id, "test/one", relays);
	const two = await member(t, id, "test/two", relays);
	await sleep(5000);
	assert.equal(one.joined.size + two.joined.size, 0);
});

test("a member sees a peer leave, and a link to it is gone", async (t) => {
	const relays = await start(t);
	const id = await create(64);
	const one = await member(t, id, "test/app", relays);
	const two = await member(t, id, "test/app", relays);
	await until(() => one.joined.size === 1);
	const [peer] = one.joined;
	assert.ok(peer);
	await two.room.leave();
	await until(() => one.joined.size === 0);
	assert.equal(one.room.link(peer), undefined);
});

test("rooms join over each relay kind alone", async (t) => {
	const relays = await start(t);
	for (const kind of kinds) {
		const only: Relays = {
			tracker: [],
			nostr: [],
			mqtt: [],
			[kind]: relays[kind],
		};
		const id = await create(64);
		const one = await member(t, id, "test/app", only);
		await member(t, id, "test/app", only);
		await until(() => one.joined.size === 1);
	}
});

test("a member with an identity is known to the others by its verified user ID", async (t) => {
	const relays = await start(t);
	const id = await create(64);
	const identity = await createIdentity();
	const one = await member(t, id, "test/app", relays, identity);
	const two = await member(t, id, "test/app", relays);
	await until(() => one.joined.size === 1 && two.joined.size === 1);
	assert.deepEqual([...two.users.values()], [identity.userId]);
	const [other] = one.users.values();
	assert.match(other ?? "", /^[0-9A-Za-z]{22}$/);
	assert.notEqual(other, identity.userId);
});
