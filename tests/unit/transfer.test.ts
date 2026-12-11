import assert from "node:assert/strict";
import { test } from "node:test";
import { chain, sha256 } from "../../src/core/digest.ts";
import {
	chainTo,
	type Flow,
	flow,
	type Received,
	receive,
	type Sent,
	type Sink,
	type Source,
	send,
} from "../../src/core/transfer.ts";
import { type End, link } from "./link.ts";

const small: Flow = {
	...flow,
	chunk: 16 * 1024,
	high: 128 * 1024,
	window: 512 * 1024,
	ackEvery: 64 * 1024,
	quiet: 2000,
};

function content(length: number): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(length);
	for (let index = 0; index < length; index++)
		data[index] = (index * 131 + (index >> 9)) & 255;
	return data;
}

function source(data: Uint8Array): Source {
	return {
		read: async (offset, length) => data.slice(offset, offset + length),
	};
}

/** A sink that takes `delay` ms per write and records what reached it and how far the receiver ran ahead of it. */
function store(end: End, delay = 0, length = 0) {
	const parts: Uint8Array[] = [];
	const state = { stored: length, ahead: 0, parts };
	const sink: Sink = {
		async write(data) {
			state.ahead = Math.max(state.ahead, end.received - state.stored);
			if (delay > 0) await new Promise((done) => setTimeout(done, delay));
			parts.push(data.slice());
			state.stored += data.length;
		},
	};
	return { state, sink };
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
	const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		all.set(part, offset);
		offset += part.length;
	}
	return all;
}

test("a slow sink keeps unacknowledged and queued bytes within the window", async () => {
	const data = content(3 * 1024 * 1024 + 777);
	const pair = link(32 * 1024);
	const target = store(pair.b, 1);
	let ahead = 0;
	const [sent, received] = await Promise.all([
		send(pair.a, {
			source: source(data),
			bytes: data.length,
			flow: small,
			progress: (count) => {
				ahead = Math.max(ahead, count.sent - count.acked);
			},
		}),
		receive(pair.b, { sink: target.sink, bytes: data.length, flow: small }),
	]);
	assert.deepEqual(sent, { type: "done", complete: true });
	assert.deepEqual(received, {
		type: "done",
		complete: true,
		stored: data.length,
	});
	assert.deepEqual(joined(target.state.parts), data);
	assert.ok(ahead > 0 && ahead <= small.window, `sender ahead ${ahead}`);
	assert.ok(
		target.state.ahead <= small.window,
		`receiver ahead ${target.state.ahead}`,
	);
	assert.ok(
		target.state.ahead > small.window / 2,
		"the sink must be the bottleneck",
	);
});

test("an empty file completes with end and done only", async () => {
	const pair = link();
	const target = store(pair.b);
	const [sent, received] = await Promise.all([
		send(pair.a, { source: source(new Uint8Array(0)), bytes: 0, flow: small }),
		receive(pair.b, { sink: target.sink, bytes: 0, flow: small }),
	]);
	assert.equal(sent.type, "done");
	assert.deepEqual(received, { type: "done", complete: true, stored: 0 });
});

test("the digest matches for equal bytes and fails the transfer for a changed byte", async () => {
	const data = content(300 * 1024 + 5);
	for (const changed of [false, true]) {
		const pair = link(
			32 * 1024,
			256 * 1024,
			changed
				? (part) => {
						const copy = part.slice();
						copy[7] = (copy[7] ?? 0) ^ 1;
						return copy;
					}
				: undefined,
		);
		const target = store(pair.b);
		const [sent, received] = await Promise.all([
			send(pair.a, {
				source: source(data),
				bytes: data.length,
				chain: chain(sha256),
				flow: small,
			}),
			receive(pair.b, {
				sink: target.sink,
				bytes: data.length,
				chain: chain(sha256),
				flow: small,
			}),
		]);
		const match = !changed;
		assert.deepEqual(sent, {
			type: "done",
			complete: match,
			digestMatch: match,
		});
		assert.deepEqual(received, {
			type: "done",
			complete: match,
			digestMatch: match,
			stored: data.length,
		});
	}
});

async function resumed(closeAt: number, digest: boolean) {
	const data = content(2 * 1024 * 1024 + 4321);
	const first = link(32 * 1024, 64 * 1024);
	const target = store(first.b, 1);
	const receiverChain = digest ? chain(sha256) : undefined;
	const watch = setInterval(() => {
		if (target.state.stored >= closeAt) {
			clearInterval(watch);
			first.close();
		}
	}, 1);
	const [paused, held]: [Sent, Received] = await Promise.all([
		send(first.a, {
			source: source(data),
			bytes: data.length,
			...(digest ? { chain: chain(sha256) } : {}),
			flow: small,
		}),
		receive(first.b, {
			sink: target.sink,
			bytes: data.length,
			...(receiverChain ? { chain: receiverChain } : {}),
			flow: small,
		}),
	]);
	clearInterval(watch);
	assert.equal(paused.type, "closed");
	assert.equal(held.type, "closed");
	if (paused.type !== "closed" || held.type !== "closed") return;
	assert.equal(held.stored, target.state.stored);
	assert.ok(paused.acked <= held.stored && held.stored <= paused.sent);
	assert.ok(held.stored < data.length, "the close must come before the end");

	const second = link(32 * 1024, 64 * 1024);
	const rest = store(second.b, 0, held.stored);
	const resumed = digest
		? await chainTo(source(data), held.stored, sha256)
		: undefined;
	assert.ok(!(resumed && "error" in resumed));
	const [sent, received] = await Promise.all([
		send(second.a, {
			source: source(data),
			bytes: data.length,
			from: held.stored,
			...(resumed ? { chain: resumed } : {}),
			flow: small,
		}),
		receive(second.b, {
			sink: rest.sink,
			bytes: data.length,
			from: held.stored,
			...(receiverChain ? { chain: receiverChain } : {}),
			flow: small,
		}),
	]);
	assert.equal(sent.type, "done");
	assert.equal(received.type, "done");
	if (sent.type === "done") assert.equal(sent.complete, true);
	assert.deepEqual(joined([...target.state.parts, ...rest.state.parts]), data);
}

test("a transfer closed part way resumes from the stored count with equal bytes", async () => {
	await resumed(700 * 1024, false);
	await resumed(1000 * 1024 + 3, true);
});

/** Runs a receiver against raw messages from a test-driven peer. */
async function hostile(
	steps: (peer: End) => void,
	bytes = 100_000,
): Promise<{ result: Received; stored: number }> {
	const pair = link();
	const target = store(pair.b);
	pair.a.listen({ message: () => {}, low: () => {}, close: () => {} });
	const result = receive(pair.b, { sink: target.sink, bytes, flow: small });
	steps(pair.a);
	return { result: await result, stored: target.state.stored };
}

test("the receiver fails on bytes over the offer, oversized chunks and stray messages", async () => {
	const cases: [string, (peer: End) => void, RegExp][] = [
		[
			"over the offer",
			(peer) => {
				for (let index = 0; index < 7; index++)
					peer.send(new Uint8Array(16 * 1024));
			},
			/more bytes than offered/,
		],
		[
			"oversized chunk",
			(peer) => peer.send(new Uint8Array(small.chunk + 1)),
			/chunk/,
		],
		["unknown text", (peer) => peer.send('{"type":"what"}'), /message/],
		[
			"ack to receiver",
			(peer) => peer.send('{"type":"ack","bytes":0}'),
			/message/,
		],
		[
			"chunk after end",
			(peer) => {
				peer.send('{"type":"end","bytes":1}');
				peer.send(new Uint8Array(1));
			},
			/after end/,
		],
	];
	for (const [name, steps, reason] of cases) {
		const { result } = await hostile(steps);
		assert.equal(result.type, "failed", name);
		if (result.type === "failed") assert.match(result.reason, reason, name);
	}
});

test("the receiver fails a sender that ignores the window, before it stores more than the window", async () => {
	const pair = link(32 * 1024, 64 * 1024);
	const target = store(pair.b, 5);
	pair.a.listen({ message: () => {}, low: () => {}, close: () => {} });
	const bytes = 8 * small.window;
	const result = receive(pair.b, { sink: target.sink, bytes, flow: small });
	for (let offset = 0; offset < bytes; offset += small.chunk)
		pair.a.send(new Uint8Array(small.chunk));
	const outcome = await result;
	assert.equal(outcome.type, "failed");
	if (outcome.type === "failed") assert.match(outcome.reason, /window/);
	assert.ok(
		target.state.stored <= small.window + small.chunk,
		`stored ${target.state.stored}`,
	);
});

test("the sender fails on an ack above its sent count, binary data, and a short read", async () => {
	const data = content(200 * 1024);
	const run = async (peer: (end: End) => void, from: Source = source(data)) => {
		const pair = link();
		pair.b.listen({
			message: () => peer(pair.b),
			low: () => {},
			close: () => {},
		});
		return send(pair.a, { source: from, bytes: data.length, flow: small });
	};
	const high = await run((end) =>
		end.send(`{"type":"ack","bytes":${data.length + 1}}`),
	);
	assert.equal(high.type, "failed");
	if (high.type === "failed") assert.match(high.reason, /ack/);
	const binary = await run((end) => end.send(new Uint8Array(1)));
	assert.equal(binary.type, "failed");
	const short = await run(() => {}, {
		read: async (offset, length) =>
			data.slice(offset, Math.min(offset + length, 100 * 1024)),
	});
	assert.equal(short.type, "failed");
	if (short.type === "failed") assert.match(short.reason, /source/);
});

test("a read or write error fails the transfer with the error text", async () => {
	const data = content(200 * 1024);
	const reading = link();
	reading.b.listen({ message: () => {}, low: () => {}, close: () => {} });
	const sent = await send(reading.a, {
		source: {
			read: async (offset, length) =>
				offset < 64 * 1024
					? data.slice(offset, offset + length)
					: { error: "The disk could not be read." },
		},
		bytes: data.length,
		flow: small,
	});
	assert.deepEqual(sent, {
		type: "failed",
		reason: "The disk could not be read.",
	});
	const writing = link();
	let writes = 0;
	const received = receive(writing.b, {
		sink: {
			write: async () =>
				++writes > 2 ? { error: "The disk is full." } : undefined,
		},
		bytes: data.length,
		flow: small,
	});
	void send(writing.a, {
		source: source(data),
		bytes: data.length,
		flow: small,
	});
	assert.deepEqual(await received, {
		type: "failed",
		reason: "The disk is full.",
		stored: 2 * small.chunk,
	});
	writing.close();
	assert.deepEqual(
		await chainTo(
			{ read: async () => ({ error: "The disk could not be read." }) },
			10,
			sha256,
		),
		{ error: "The disk could not be read." },
	);
});

test("each side fails when it sees no progress for the quiet time", async () => {
	const quiet = { ...small, quiet: 300 };
	const pair = link();
	pair.b.listen({ message: () => {}, low: () => {}, close: () => {} });
	const started = Date.now();
	const sent = await send(pair.a, {
		source: source(content(4 * small.window)),
		bytes: 4 * small.window,
		flow: quiet,
	});
	assert.equal(sent.type, "failed");
	if (sent.type === "failed") assert.match(sent.reason, /no progress/i);
	assert.ok(Date.now() - started < 3000);
	const other = link();
	const received = await receive(other.b, {
		sink: store(other.b).sink,
		bytes: 10,
		flow: quiet,
	});
	assert.equal(received.type, "failed");
	if (received.type === "failed") assert.match(received.reason, /no progress/i);
});
