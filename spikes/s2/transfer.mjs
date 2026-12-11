/**
 * Spike S1/S2: the three candidate data paths, written against the standard WebRTC and Trystero APIs only, so
 * that the same file runs on werift and in a browser. A sender pushes `bytes` bytes of one reused random chunk;
 * a receiver counts them. Every function resolves with counters when the receiver has confirmed the total.
 */

const seedText = new TextEncoder().encode("peer-file-send|chain|v1");
const defaults = {
	ackEvery: 1024 * 1024,
	window: 8 * 1024 * 1024,
	high: 1024 * 1024,
	low: 256 * 1024,
};
const units = { k: 1024, m: 1024 * 1024 };

/** Parses `high=4m,window=32m` into byte counts; the keys are those of `defaults`. */
export function parseFlow(text = "") {
	const flow = {};
	for (const item of text.split(",").filter(Boolean)) {
		const [key, value] = item.split("=");
		if (!(key in defaults)) throw new Error(`unknown flow key ${key}`);
		const [, digits, unit = ""] = /^(\d+)([km]?)$/.exec(value) ?? [];
		if (!digits) throw new Error(`bad flow value ${item}`);
		flow[key] = Number(digits) * (units[unit] ?? 1);
	}
	return flow;
}

const sha256 = async (bytes) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

async function xxh3() {
	const url = new URL("./xxh3.wasm", import.meta.url);
	const bytes = globalThis.process?.versions?.node
		? await (await import("node:fs/promises")).readFile(url)
		: await (await fetch(url)).arrayBuffer();
	const { instance } = await WebAssembly.instantiate(bytes, {});
	const x = instance.exports;
	const ptr = x.buf();
	return (part) => {
		new Uint8Array(x.memory.buffer, ptr, part.length).set(part);
		return BigInt.asUintN(64, x.xxh3(part.length));
	};
}

/**
 * Per-chunk hash folded into one order-sensitive 64-bit value: `chain` is the chained SHA-256 above,
 * `sha256` takes the first 8 bytes of each chunk's SHA-256, `xxh3` uses the Rust wasm xxh3-64.
 */
async function hasher(mode) {
	if (!mode) return null;
	if (mode === "chain") return chain();
	const one =
		mode === "xxh3"
			? await xxh3()
			: async (part) =>
					new DataView((await sha256(part)).buffer).getBigUint64(0);
	let fold = 0n;
	return {
		async add(part) {
			fold = BigInt.asUintN(64, fold * 1000003n + (await one(part)));
		},
		value: async () => fold.toString(16),
	};
}

/**
 * Control round trip under load: the sender pings every 100 ms on a second negotiated channel (id 3), the
 * receiver echoes, and the sender keeps the round-trip times.
 */
function pinger(connection, role) {
	const channel = connection.createDataChannel("sf-ping", {
		negotiated: true,
		id: 3,
		ordered: true,
	});
	const rtts = [];
	let timer = null;
	channel.onmessage = ({ data }) => {
		if (role === "recv") channel.send(data);
		else rtts.push(performance.now() - Number(data));
	};
	if (role === "send")
		channel.onopen = () => {
			timer = setInterval(() => {
				if (channel.readyState === "open")
					channel.send(String(performance.now()));
			}, 100);
		};
	return {
		stop() {
			clearInterval(timer);
			return spread(rtts);
		},
	};
}

function spread(values) {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const at = (q) =>
		Math.round(
			sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))],
		);
	return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

/** Chained digest: R0 = SHA-256(seed), Ri = SHA-256(R(i-1) || chunk i). */
function chain() {
	let tail = sha256(seedText);
	return {
		add(chunk) {
			tail = tail.then((previous) => {
				const joined = new Uint8Array(previous.length + chunk.length);
				joined.set(previous);
				joined.set(chunk, previous.length);
				return sha256(joined);
			});
			return tail;
		},
		value: async () =>
			Array.from(await tail, (byte) => byte.toString(16).padStart(2, "0")).join(
				"",
			),
	};
}

function chunkOf(size) {
	const chunk = new Uint8Array(size);
	for (let offset = 0; offset < size; offset += 65536)
		crypto.getRandomValues(chunk.subarray(offset, offset + 65536));
	return chunk;
}

/** Trystero action path: `chunk` bytes per `send`; inline up to about 16 KiB, a bulk transfer above. */
export function actionSender(room, peerId, { bytes, chunk }) {
	const data = room.makeAction("data");
	const ctl = room.makeAction("ctl");
	const done = Promise.withResolvers();
	ctl.onMessage((message) => done.resolve(message));
	return (async () => {
		const payload = chunkOf(chunk);
		const started = performance.now();
		for (let sent = 0; sent < bytes; sent += chunk)
			await data.send(
				sent + chunk > bytes ? payload.subarray(0, bytes - sent) : payload,
				{ target: peerId },
			);
		const handed = performance.now();
		const reply = await done.promise;
		return {
			ms: performance.now() - started,
			handedMs: handed - started,
			confirmed: reply.bytes,
		};
	})();
}

export function actionReceiver(room, { bytes }) {
	const data = room.makeAction("data");
	const ctl = room.makeAction("ctl");
	const done = Promise.withResolvers();
	let received = 0;
	data.onMessage((payload, { peerId }) => {
		received += payload.byteLength;
		if (received >= bytes) {
			ctl.send({ bytes: received }, { target: peerId });
			done.resolve({ received });
		}
	});
	return done.promise;
}

function negotiated(connection) {
	const channel = connection.createDataChannel("sf-data", {
		negotiated: true,
		id: 2,
		ordered: true,
	});
	channel.binaryType = "arraybuffer";
	const open = Promise.withResolvers();
	if (channel.readyState === "open") open.resolve();
	channel.onopen = () => open.resolve();
	return { channel, open: open.promise };
}

/**
 * Watches a transfer: `state` holds the live counters, and `failed` resolves with a failure and a snapshot when
 * the channel closes before the transfer finishes or no progress is seen for `quietMs`.
 * Event times are wall-clock milliseconds, so the two peers' events can be merged.
 */
function watcher(connection, channel, quietMs, probe) {
	const state = { phase: "open", events: [] };
	let last = performance.now();
	const note = (event) => {
		state.events.push(`${Date.now()} ${event}`);
		if (state.events.length > 30) state.events.shift();
	};
	const closed = Promise.withResolvers();
	channel.addEventListener?.("close", () => {
		note("channel close");
		if (state.phase !== "finished")
			closed.resolve({ failed: `channel closed in phase ${state.phase}` });
	});
	channel.addEventListener?.("error", (e) =>
		note(`channel error ${e?.error?.message ?? ""}`),
	);
	for (const type of ["connectionstatechange", "iceconnectionstatechange"])
		connection.addEventListener?.(type, () =>
			note(
				`${type} ${connection.connectionState}/${connection.iceConnectionState}`,
			),
		);
	const stalled = new Promise((resolve) => {
		const timer = setInterval(() => {
			if (state.phase === "finished") clearInterval(timer);
			else if (performance.now() - last > quietMs) {
				clearInterval(timer);
				resolve({
					failed: `no progress for ${quietMs} ms in phase ${state.phase}`,
				});
			}
		}, 500);
	});
	const snapshot = () => ({
		...state,
		channel: channel.readyState,
		buffered: channel.bufferedAmount,
		connection: connection.connectionState,
		ice: connection.iceConnectionState,
	});
	if (probe) probe.snapshot = snapshot;
	return {
		state,
		failed: Promise.race([stalled, closed.promise]).then((failure) => ({
			...failure,
			...snapshot(),
		})),
		note,
		tick: () => {
			last = performance.now();
		},
	};
}

/**
 * Own negotiated channel, sender side: waits for `bufferedamountlow` above `high` queued bytes, keeps at most
 * `ackWindow` bytes without an acknowledgement, sends `end` after the last chunk, and succeeds only on `done`.
 * The caller closes the connection after this resolves; the receiver never closes first.
 */
export function ownSender(
	connection,
	{ bytes, chunk, digest, hash, flow: tune, quietMs = 30_000, probe },
) {
	const { high, low, window: ackWindow, ackEvery } = { ...defaults, ...tune };
	const { channel, open } = negotiated(connection);
	const ping = pinger(connection, "send");
	const watch = watcher(connection, channel, quietMs, probe);
	channel.bufferedAmountLowThreshold = low;
	let acked = 0;
	let wake = () => {};
	const marks = [];
	const lags = [];
	const done = Promise.withResolvers();
	channel.onbufferedamountlow = () => {
		watch.tick();
		wake();
	};
	channel.onmessage = ({ data }) => {
		watch.tick();
		const message = JSON.parse(data);
		if (message.type === "ack") {
			acked = message.bytes;
			const now = performance.now();
			while (marks.length && marks[0][0] <= acked)
				lags.push(now - marks.shift()[1]);
		}
		if (message.type === "done") {
			watch.note("done");
			done.resolve(message);
		}
		watch.state.acked = acked;
		wake();
	};
	const pause = () =>
		new Promise((resolve) => {
			wake = resolve;
		});
	const run = (async () => {
		await open;
		watch.tick();
		watch.state.phase = "sending";
		const payload = chunkOf(chunk);
		const sum = await hasher(hash ?? (digest ? "chain" : undefined));
		const started = performance.now();
		let maxUnacked = 0;
		let maxBuffered = 0;
		for (let sent = 0; sent < bytes; ) {
			const part =
				sent + chunk > bytes ? payload.subarray(0, bytes - sent) : payload;
			while (
				channel.bufferedAmount > high ||
				sent + part.length - acked > ackWindow
			)
				await pause();
			if (sum) await sum.add(part);
			channel.send(part);
			const before = sent;
			sent += part.length;
			if (Math.floor(sent / ackEvery) > Math.floor(before / ackEvery))
				marks.push([Math.floor(sent / ackEvery) * ackEvery, performance.now()]);
			watch.state.sent = sent;
			maxUnacked = Math.max(maxUnacked, sent - acked);
			maxBuffered = Math.max(maxBuffered, channel.bufferedAmount);
		}
		channel.send(
			JSON.stringify({
				type: "end",
				bytes,
				...(sum ? { digest: await sum.value() } : {}),
			}),
		);
		watch.state.phase = "waiting for done";
		watch.note("end sent");
		const handed = performance.now();
		const reply = await done.promise;
		watch.state.phase = "finished";
		return {
			ms: performance.now() - started,
			handedMs: handed - started,
			confirmed: reply.bytes,
			digestMatch: reply.digestMatch,
			maxUnacked,
			maxBuffered,
			maxMessageSize: connection.sctp?.maxMessageSize,
			flow: { chunk, high, low, window: ackWindow, ackEvery },
			hash: hash ?? (digest ? "chain" : null),
			ackLagMs: spread(lags),
			pingMs: ping.stop(),
		};
	})();
	return Promise.race([run, watch.failed]);
}

/**
 * Own negotiated channel, receiver side: acknowledges stored bytes, answers `end` with `done` after the check,
 * and then leaves the close to the sender.
 */
export function ownReceiver(
	connection,
	{ digest, hash, flow: tune, quietMs = 30_000, probe },
) {
	const { ackEvery } = { ...defaults, ...tune };
	const { channel } = negotiated(connection);
	pinger(connection, "recv");
	const watch = watcher(connection, channel, quietMs, probe);
	watch.state.phase = "receiving";
	const done = Promise.withResolvers();
	const mode = hash ?? (digest ? "chain" : undefined);
	let sum = null;
	const ready = hasher(mode).then((made) => {
		sum = made;
	});
	let received = 0;
	let stored = 0;
	let acked = 0;
	let maxPending = 0;
	const store = async (chunk) => {
		if (sum) await sum.add(chunk);
		stored += chunk.length;
		watch.state.stored = stored;
		maxPending = Math.max(maxPending, received - stored);
		if (stored - acked >= ackEvery) {
			acked = stored;
			channel.send(JSON.stringify({ type: "ack", bytes: stored }));
		}
	};
	let queue = ready;
	channel.onmessage = ({ data }) => {
		watch.tick();
		if (typeof data !== "string") {
			const chunk = new Uint8Array(data);
			received += chunk.length;
			watch.state.received = received;
			queue = mode ? queue.then(() => store(chunk)) : store(chunk);
			return;
		}
		const end = JSON.parse(data);
		watch.note("end received");
		queue = Promise.resolve(queue).then(async () => {
			const digestMatch = sum ? (await sum.value()) === end.digest : undefined;
			const complete = stored === end.bytes && digestMatch !== false;
			channel.send(
				JSON.stringify({ type: "done", bytes: stored, complete, digestMatch }),
			);
			watch.note("done sent");
			watch.state.phase = "finished";
			done.resolve({ received: stored, complete, digestMatch, maxPending });
		});
	};
	return Promise.race([done.promise, watch.failed]);
}
