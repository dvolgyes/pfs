/**
 * The file bytes over one data channel (ADR 0003): chunks in order, at most one window without an acknowledgement,
 * `end` as the last message, and `done` from the receiver after its sink has stored every byte and the check has run.
 * A close before `done` pauses both sides with their counts, so that a new channel can resume from the stored count
 * (PLAN.md, "Resume after a lost connection"; tla/TransferClose.tla).
 */

import { block, type Chain, chain, type Hash } from "./digest.ts";
import { data as parse } from "./protocol.ts";

export interface Events {
	message(data: string | Uint8Array): void;
	/** The queued bytes dropped to the low threshold of `Flow`. */
	low(): void;
	/** The channel or its connection closed; it fires at most once. */
	close(): void;
}

/** The data channel as the transfer needs it; a send after the close is ignored. */
export interface Wire {
	/** The bytes queued in the channel and not yet sent. */
	buffered(): number;
	send(data: string | Uint8Array<ArrayBuffer>): void;
	/** Sets the handlers, in place of the previous ones. */
	listen(events: Events): void;
}

export interface Flow {
	/** The largest chunk the sender sends and the receiver accepts. */
	readonly chunk: number;
	/** The sender waits while more bytes than this are queued in the channel. */
	readonly high: number;
	/** The queued count at which the channel fires `low`. */
	readonly low: number;
	/** The most bytes in flight without an acknowledgement. */
	readonly window: number;
	readonly ackEvery: number;
	/** Each side fails after this many milliseconds without progress. */
	readonly quiet: number;
}

export const flow: Flow = {
	chunk: 65536,
	high: 1024 * 1024,
	low: 256 * 1024,
	window: 8 * 1024 * 1024,
	ackEvery: 1024 * 1024,
	quiet: 30_000,
};

/** A failed read or write, with a text for the user; the transfer fails with it. */
export interface Fault {
	readonly error: string;
}

/** The file on the sending side; a read past the end returns fewer bytes. */
export interface Source {
	read(
		offset: number,
		length: number,
	): Promise<Uint8Array<ArrayBuffer> | Fault>;
}

/** The file on the receiving side; each write appends. */
export interface Sink {
	write(data: Uint8Array): Promise<Fault | undefined>;
}

export type Sent =
	| {
			readonly type: "done";
			readonly complete: boolean;
			readonly digestMatch?: boolean;
	  }
	| { readonly type: "closed"; readonly sent: number; readonly acked: number }
	| { readonly type: "failed"; readonly reason: string };

export type Received =
	| {
			readonly type: "done";
			readonly complete: boolean;
			readonly digestMatch?: boolean;
			readonly stored: number;
	  }
	| { readonly type: "closed"; readonly stored: number }
	| {
			readonly type: "failed";
			readonly reason: string;
			readonly stored: number;
	  };

export interface Count {
	readonly sent: number;
	readonly acked: number;
}

export interface Sending {
	readonly source: Source;
	/** The size in the offer. */
	readonly bytes: number;
	/** The count to start from: 0, or the stored count of a resume. */
	readonly from?: number;
	/** The digest chain over the bytes before `from`, if the offer has the digest on. */
	readonly chain?: Chain;
	readonly flow?: Flow;
	readonly progress?: (count: Count) => void;
}

export interface Receiving {
	readonly sink: Sink;
	/** The size in the offer. */
	readonly bytes: number;
	/** The count the sink holds already. */
	readonly from?: number;
	/** The digest chain over the stored bytes, if the offer has the digest on. */
	readonly chain?: Chain;
	readonly flow?: Flow;
	readonly progress?: (stored: number) => void;
}

const silent: Events = { message: () => {}, low: () => {}, close: () => {} };

function watch(quiet: number, stalled: () => void) {
	let last = Date.now();
	const timer = setInterval(
		() => {
			if (Date.now() - last > quiet) stalled();
		},
		Math.min(1000, quiet / 4),
	);
	return {
		touch: () => {
			last = Date.now();
		},
		stop: () => clearInterval(timer),
	};
}

function stalled(quiet: number): string {
	return `No progress for ${quiet / 1000} s.`;
}

/** Sends `job.bytes - from` bytes and `end`, and resolves on `done`, on a close, or on a failure. */
export function send(wire: Wire, job: Sending): Promise<Sent> {
	const { chunk, high, window, quiet } = job.flow ?? flow;
	let sent = job.from ?? 0;
	let acked = sent;
	let ended = false;
	let outcome: Sent | undefined;
	let wake = () => {};
	const over = () => outcome !== undefined;
	const finish = (result: Sent) => {
		outcome ??= result;
		wake();
	};
	const fail = (reason: string) => finish({ type: "failed", reason });
	const timer = watch(quiet, () => fail(stalled(quiet)));
	const touch = () => {
		timer.touch();
		wake();
	};
	wire.listen({
		message(raw) {
			touch();
			const message = typeof raw === "string" ? parse(raw) : undefined;
			if (message?.type === "ack" && message.bytes >= acked) {
				if (message.bytes > sent)
					return fail("The receiver acknowledged bytes that were not sent.");
				acked = message.bytes;
				job.progress?.({ sent, acked });
			} else if (message?.type === "done" && ended)
				finish({
					type: "done",
					complete: message.complete,
					...(message.digestMatch === undefined
						? {}
						: { digestMatch: message.digestMatch }),
				});
			else fail("The receiver sent an invalid message.");
		},
		low: touch,
		close: () => finish({ type: "closed", sent, acked }),
	});
	const pause = () =>
		new Promise<void>((resolve) => {
			wake = resolve;
		});
	return (async () => {
		while (!over() && sent < job.bytes) {
			const length = Math.min(chunk, job.bytes - sent);
			if (wire.buffered() > high || sent + length - acked > window) {
				await pause();
				continue;
			}
			const part = await job.source.read(sent, length);
			if (over()) break;
			if (!(part instanceof Uint8Array)) {
				fail(part.error);
				break;
			}
			if (part.length !== length) {
				fail("The source file changed: it has fewer bytes than offered.");
				break;
			}
			await job.chain?.add(part);
			wire.send(part);
			sent += length;
			job.progress?.({ sent, acked });
		}
		if (!over()) {
			const digest = await job.chain?.value();
			wire.send(
				JSON.stringify({
					type: "end",
					bytes: job.bytes,
					...(digest === undefined ? {} : { digest }),
				}),
			);
			ended = true;
		}
		while (!over()) await pause();
		timer.stop();
		wire.listen(silent);
		return outcome as Sent;
	})();
}

/**
 * Stores chunks in order and acknowledges stored bytes; answers `end` with `done` after the check.
 * A close waits for the writes that are under way and resolves with the stored count; a failure skips them.
 */
export function receive(wire: Wire, job: Receiving): Promise<Received> {
	const { chunk, window, ackEvery, quiet } = job.flow ?? flow;
	let received = job.from ?? 0;
	let stored = received;
	let acked = received;
	let ended = false;
	let stopped = false;
	let settled = false;
	let queue = Promise.resolve();
	let resolve: (result: Received) => void = () => {};
	const result = new Promise<Received>((done) => {
		resolve = done;
	});
	const settle = (outcome: () => Received) => {
		if (settled) return;
		settled = true;
		timer.stop();
		wire.listen(silent);
		queue = queue.then(() => resolve(outcome()));
	};
	const fail = (reason: string) => {
		stopped = true;
		settle(() => ({ type: "failed", reason, stored }));
	};
	const timer = watch(quiet, () => fail(stalled(quiet)));
	const store = async (part: Uint8Array) => {
		if (stopped) return;
		const fault = await job.sink.write(part);
		if (fault) return fail(fault.error);
		await job.chain?.add(part);
		stored += part.length;
		timer.touch();
		job.progress?.(stored);
		if (stored - acked >= ackEvery) {
			acked = stored;
			wire.send(JSON.stringify({ type: "ack", bytes: stored }));
		}
	};
	const finish = async (bytes: number, digest: string | undefined) => {
		if (stopped) return;
		const digestMatch = job.chain
			? digest === (await job.chain.value())
			: undefined;
		const complete =
			stored === job.bytes && bytes === job.bytes && digestMatch !== false;
		const check = digestMatch === undefined ? {} : { digestMatch };
		wire.send(
			JSON.stringify({ type: "done", bytes: stored, complete, ...check }),
		);
		settle(() => ({ type: "done", complete, ...check, stored }));
	};
	wire.listen({
		message(raw) {
			timer.touch();
			if (ended) return fail("The sender sent data after end.");
			if (typeof raw !== "string") {
				if (raw.length > chunk)
					return fail(
						`The sender sent a chunk of ${raw.length} bytes; the limit is ${chunk}.`,
					);
				if (received + raw.length > job.bytes)
					return fail("The sender sent more bytes than offered.");
				if (received + raw.length - acked > window)
					return fail("The sender sent more than the window allows.");
				received += raw.length;
				queue = queue.then(() => store(raw));
				return;
			}
			const message = parse(raw);
			if (message?.type !== "end")
				return fail("The sender sent an invalid message.");
			ended = true;
			queue = queue.then(() => finish(message.bytes, message.digest));
		},
		low: () => {},
		close: () => settle(() => ({ type: "closed", stored })),
	});
	return result;
}

/** A chain over the first `bytes` bytes of `source`, for a sender that resumes with the digest on. */
export async function chainTo(
	source: Source,
	bytes: number,
	hash: Hash,
): Promise<Chain | Fault> {
	const sum = chain(hash);
	for (let offset = 0; offset < bytes; offset += block) {
		const length = Math.min(block, bytes - offset);
		const part = await source.read(offset, length);
		if (!(part instanceof Uint8Array)) return part;
		if (part.length !== length)
			return { error: "The source file changed: it is shorter than before." };
		await sum.add(part);
	}
	return sum;
}
