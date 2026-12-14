import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { backends } from "../../src/cli/backend.ts";
import { create } from "../../src/core/id.ts";
import { type Control, transferValue } from "../../src/core/protocol.ts";
import { flow, receive } from "../../src/core/transfer.ts";
import type { Relays } from "../../src/p2p/config.ts";
import { type Fetching, fetch, type Store } from "../../src/p2p/receiver.ts";
import { type Offered, type Report, serve } from "../../src/p2p/sender.ts";
import { open } from "../../src/p2p/session.ts";
import { type Line, wire } from "../../src/p2p/wire.ts";
import { RelayHub } from "../../src/testing/hub.ts";

const polyfill = await backends["webrtc-node"]();

/** A backend that records each connection it makes, so that a test can cut one. */
function recorded() {
	const made: RTCPeerConnection[] = [];
	class Recorded extends polyfill {
		constructor(config?: RTCConfiguration) {
			super(config);
			made.push(this);
		}
	}
	return { made, polyfill: Recorded as typeof RTCPeerConnection };
}

async function relays(t: TestContext): Promise<Relays> {
	const hub = await RelayHub.start();
	t.after(() => hub.close());
	return { tracker: [], nostr: hub.urls("nostr"), mqtt: [] };
}

function file(
	data: Uint8Array,
	name = "a.bin",
): Offered & { changed: boolean } {
	return {
		name,
		bytes: data.length,
		changed: false,
		async read(offset, length) {
			return data.slice(offset, offset + length);
		},
		async unchanged() {
			return !this.changed;
		},
	};
}

interface Kept extends Store {
	readonly data: () => Uint8Array;
	readonly state: () => "open" | "committed" | "discarded";
}

function store(delay = 0): Kept {
	let parts: Uint8Array[] = [];
	let state: "open" | "committed" | "discarded" = "open";
	const data = () => Buffer.concat(parts);
	return {
		data,
		state: () => state,
		async write(chunk) {
			if (delay) await sleep(delay);
			parts.push(chunk.slice());
		},
		async truncate(bytes) {
			parts = [data().subarray(0, bytes)];
		},
		async commit() {
			state = "committed";
			return { saved: "kept" };
		},
		async discard() {
			state = "discarded";
		},
	};
}

function report(log: string[]): Report {
	return {
		status: (text) => log.push(text),
		progress: () => {},
		problem: (text) => log.push(`problem: ${text}`),
	};
}

async function pair(
	t: TestContext,
	data: Uint8Array,
	options: {
		sink?: Kept;
		decide?: Fetching["decide"];
		sent?: ReturnType<typeof file>;
		message?: string;
	} = {},
) {
	const list = await relays(t);
	const id = await create(64);
	const sendSide = recorded();
	const receiveSide = recorded();
	const sink = options.sink ?? store();
	const source = options.sent ?? file(data);
	const offers: unknown[] = [];
	const log: string[] = [];
	const sender = await serve({
		join: { id, relays: list, stun: [], polyfill: sendSide.polyfill },
		file: source,
		...(options.message === undefined
			? {}
			: { message: () => options.message }),
		report: report(log),
		pause: 20_000,
	});
	const receiver = await fetch({
		join: { id, relays: list, stun: [], polyfill: receiveSide.polyfill },
		report: report(log),
		decide:
			options.decide ??
			(async (offer) => {
				offers.push(offer);
				return true;
			}),
		create: async () => sink,
		pause: 20_000,
		linger: 2000,
	});
	t.after(async () => {
		await sender.cancel("The test ended.");
		await receiver.cancel("The test ended.");
	});
	return {
		sender,
		receiver,
		sink,
		source,
		offers,
		log,
		sendSide,
		receiveSide,
		id,
		list,
	};
}

test("a file arrives whole and both sides check its hash", async (t) => {
	const data = randomBytes(3 * 1024 * 1024 + 123);
	const { sender, receiver, sink, offers } = await pair(t, data, {
		message: "Ann\u001b[31m",
	});
	assert.deepEqual(await sender.outcome, { ok: true });
	assert.deepEqual(await receiver.outcome, { ok: true, saved: "kept" });
	assert.ok(Buffer.from(sink.data()).equals(data));
	assert.equal(sink.state(), "committed");
	assert.deepEqual(offers, [
		{ name: "a.bin", bytes: data.length, message: "Ann�[31m" },
	]);
});

test("the receiver says that it saves the file while the commit runs", async (t) => {
	const kept = store();
	let shown: string | undefined;
	const parts = await pair(t, randomBytes(50_000), {
		sink: {
			...kept,
			async commit() {
				shown = parts.log.at(-1);
				return kept.commit();
			},
		},
	});
	assert.deepEqual(await parts.receiver.outcome, { ok: true, saved: "kept" });
	assert.equal(shown, "Saving the file.");
});

test("a key serves one transfer: a later receiver gets no offer", async (t) => {
	const { sender, receiver, id, list } = await pair(t, randomBytes(50_000));
	assert.deepEqual(await sender.outcome, { ok: true });
	assert.equal((await receiver.outcome).ok, true);
	const log: string[] = [];
	let asked = false;
	const late = await fetch({
		join: { id, relays: list, stun: [], polyfill },
		report: report(log),
		decide: async () => {
			asked = true;
			return true;
		},
		create: async () => store(),
	});
	t.after(() => late.cancel("The test ended."));
	await sleep(4000);
	assert.equal(asked, false);
	assert.deepEqual(log, []);
});

test("a receiver refuses an offer without the hash before it asks the user", async (t) => {
	const list = await relays(t);
	const id = await create(64);
	let asked = false;
	const receiver = await fetch({
		join: { id, relays: list, stun: [], polyfill },
		report: report([]),
		decide: async () => {
			asked = true;
			return true;
		},
		create: async () => store(),
	});
	t.after(() => receiver.cancel("The test ended."));
	const answers: Control[] = [];
	const session = await open({
		id,
		role: "sender",
		relays: list,
		stun: [],
		polyfill,
		handlers: {
			paired: (peer) =>
				void peer.send({
					type: "offer",
					name: "a.bin",
					bytes: 10,
					digest: false,
					transfer: transferValue(),
				}),
			lost: () => {},
			control: (_, message) => void answers.push(message),
			problem: () => {},
		},
	});
	t.after(() => session.leave());
	const error = "The sender sent no hash; the file was not accepted.";
	assert.deepEqual(await receiver.outcome, { ok: false, error });
	assert.equal(asked, false);
	const deadline = Date.now() + 5000;
	while (answers.length === 0 && Date.now() < deadline) await sleep(20);
	assert.deepEqual(answers, [{ type: "abort", reason: error }]);
});

test("a sender fails when the receiver does not check the hash", async (t) => {
	const list = await relays(t);
	const id = await create(64);
	const data = randomBytes(100_000);
	const sender = await serve({
		join: { id, relays: list, stun: [], polyfill },
		file: file(data),
		report: report([]),
	});
	t.after(() => sender.cancel("The test ended."));
	const sink = store();
	let line: Line | undefined;
	const session = await open({
		id,
		role: "receiver",
		relays: list,
		stun: [],
		polyfill,
		handlers: {
			paired: (peer) => {
				line = wire(peer.connection, flow);
			},
			lost: () => {},
			control: (peer, message) => {
				if (message.type !== "offer" || !line) return;
				void receive(line, { sink, bytes: data.length, flow });
				void peer.send({ type: "accept" });
			},
			problem: () => {},
		},
	});
	t.after(() => session.leave());
	assert.deepEqual(await sender.outcome, {
		ok: false,
		error: "The receiver did not check the hash.",
	});
});

test("a refused offer ends both sides and stores nothing", async (t) => {
	const { sender, receiver } = await pair(t, randomBytes(1000), {
		decide: async () => false,
	});
	assert.deepEqual(await sender.outcome, {
		ok: false,
		error: "The receiver refused the file.",
	});
	assert.equal((await receiver.outcome).ok, false);
});

test("an offered name outside the name rule is refused before the prompt", async (t) => {
	let asked = false;
	const { sender, receiver } = await pair(t, randomBytes(10), {
		sent: file(randomBytes(10), "../x"),
		decide: async () => {
			asked = true;
			return true;
		},
	});
	const result = await receiver.outcome;
	assert.equal(result.ok, false);
	assert.match(result.ok ? "" : result.error, /name was refused/);
	assert.equal((await sender.outcome).ok, false);
	assert.equal(asked, false);
});

for (const side of ["sender", "receiver"] as const) {
	test(`the transfer resumes after the ${side} loses its connection`, async (t) => {
		const data = randomBytes(6 * 1024 * 1024);
		const sink = store(2);
		const parts = await pair(t, data, { sink });
		const cut = side === "sender" ? parts.sendSide : parts.receiveSide;
		const deadline = Date.now() + 20_000;
		while (sink.data().length < 1024 * 1024) {
			assert.ok(Date.now() < deadline, "no bytes arrived");
			await sleep(20);
		}
		for (const connection of cut.made) connection.close();
		assert.deepEqual(await parts.sender.outcome, { ok: true });
		assert.deepEqual(await parts.receiver.outcome, { ok: true, saved: "kept" });
		assert.ok(Buffer.from(sink.data()).equals(data));
		const resumed = parts.log
			.map((line) => /^Resuming at byte (\d+)\.$/.exec(line)?.[1])
			.filter((count) => count !== undefined)
			.map(Number);
		assert.ok(resumed.length >= 2, parts.log.join("\n"));
		assert.ok(
			resumed.every((count) => count >= 1024 * 1024),
			`${resumed}`,
		);
	});
}

/** Larger than the sender's window plus the bytes stored before the cut, so the sender cannot have sent it all. */
const size = 24 * 1024 * 1024;

/**
 * A receiver that stores the first part, cuts its connection, and answers the next offer with `resume` from
 * `answer`, which sees the transfer value of the first offer and the stored count.
 */
async function hostile(
	t: TestContext,
	answer: (transfer: string, stored: number) => Control,
) {
	const list = await relays(t);
	const id = await create(64);
	const data = randomBytes(size);
	const log: string[] = [];
	const sender = await serve({
		join: { id, relays: list, stun: [], polyfill },
		file: file(data),
		report: report(log),
		pause: 20_000,
	});
	t.after(() => sender.cancel("The test ended."));
	const sink = store(2);
	let transfer = "";
	let line: Line | undefined;
	let paired: RTCPeerConnection | undefined;
	const session = await open({
		id,
		role: "receiver",
		relays: list,
		stun: [],
		polyfill,
		handlers: {
			paired: (peer) => {
				paired ??= peer.connection;
				line = wire(peer.connection, flow);
			},
			lost: () => {},
			control: (peer, message) => {
				if (message.type !== "offer" || !line) return;
				if (message.transfer) {
					transfer = message.transfer;
					void receive(line, { sink, bytes: data.length, flow });
					void peer.send({ type: "accept" });
				} else void peer.send(answer(transfer, sink.data().length));
			},
			problem: () => {},
		},
	});
	t.after(() => session.leave());
	while (sink.data().length < 1024 * 1024) await sleep(20);
	paired?.close();
	return sender.outcome;
}

test("a resume with another transfer value ends the transfer", async (t) => {
	const outcome = await hostile(t, (_, bytes) => ({
		type: "resume",
		transfer: "A".repeat(22),
		bytes,
	}));
	assert.deepEqual(outcome, {
		ok: false,
		error: "The resume does not name this transfer.",
	});
});

test("a resume above the bytes sent ends the transfer", async (t) => {
	const outcome = await hostile(t, (transfer) => ({
		type: "resume",
		transfer,
		bytes: size,
	}));
	assert.equal(outcome.ok, false);
	assert.match(outcome.ok ? "" : outcome.error, /only \d+ were sent/);
});

test("a source that changed during the pause ends the transfer and deletes the copy", async (t) => {
	const data = randomBytes(6 * 1024 * 1024);
	const sink = store(2);
	const sent = file(data);
	const parts = await pair(t, data, { sink, sent });
	while (sink.data().length < 1024 * 1024) await sleep(20);
	sent.changed = true;
	for (const connection of parts.receiveSide.made) connection.close();
	assert.deepEqual(await parts.sender.outcome, {
		ok: false,
		error: "The file changed after the offer.",
	});
	assert.equal((await parts.receiver.outcome).ok, false);
	assert.equal(sink.state(), "discarded");
});
