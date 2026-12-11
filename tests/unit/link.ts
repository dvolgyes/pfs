import type { Events, Wire } from "../../src/core/transfer.ts";

/** One end of a fake channel pair, with the counters that the tests read. */
export interface End extends Wire {
	/** Binary bytes this end has received. */
	readonly received: number;
}

export interface Link {
	readonly a: End;
	readonly b: End;
	/** Ends the link: undelivered messages are lost and both ends see a close. */
	close(): void;
}

/**
 * An in-memory ordered channel pair: each end queues what it sends, and a pump delivers up to `rate` bytes per
 * event-loop turn, so `buffered()` grows when a sender writes faster than the link moves. `low` fires when the
 * queue drops to `low` bytes or fewer. `change` may replace a binary message on its way.
 */
export function link(
	low = 64 * 1024,
	rate = 256 * 1024,
	change?: (data: Uint8Array) => Uint8Array,
): Link {
	let closed = false;
	let pumping = false;
	const silent: Events = {
		message: () => {},
		low: () => {},
		close: () => {},
	};
	const make = () => {
		const queue: (string | Uint8Array)[] = [];
		const state = { events: silent, buffered: 0, received: 0, queue };
		return state;
	};
	const left = make();
	const right = make();
	const size = (data: string | Uint8Array) =>
		typeof data === "string" ? data.length : data.length;
	const pump = () => {
		if (pumping || closed) return;
		pumping = true;
		setImmediate(() => {
			pumping = false;
			if (closed) return;
			for (const [from, to] of [
				[left, right],
				[right, left],
			] as const) {
				let budget = rate;
				while (budget > 0 && from.queue.length > 0 && !closed) {
					const data = from.queue.shift() as string | Uint8Array;
					const before = from.buffered;
					from.buffered -= size(data);
					budget -= size(data);
					if (typeof data === "string") to.events.message(data);
					else {
						to.received += data.length;
						to.events.message(change ? change(data) : data);
					}
					if (before > low && from.buffered <= low) from.events.low();
				}
			}
			if (left.queue.length + right.queue.length > 0) pump();
		});
	};
	const end = (state: ReturnType<typeof make>): End => ({
		get received() {
			return state.received;
		},
		buffered: () => state.buffered,
		send(data) {
			if (closed) return;
			const copy = typeof data === "string" ? data : data.slice();
			state.queue.push(copy);
			state.buffered += size(copy);
			pump();
		},
		listen(events) {
			state.events = events;
		},
	});
	return {
		a: end(left),
		b: end(right),
		close() {
			if (closed) return;
			closed = true;
			left.queue.length = 0;
			right.queue.length = 0;
			setImmediate(() => {
				left.events.close();
				right.events.close();
			});
		},
	};
}
