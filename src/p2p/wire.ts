import type { Events, Flow, Wire } from "../core/transfer.ts";

export interface Line extends Wire {
	/** True when the channel opens, false when it closes first. */
	readonly open: Promise<boolean>;
	/** Closes the channel and reports the close once; for a partner that left the room. */
	readonly end: () => void;
}

const silent: Events = { message: () => {}, low: () => {}, close: () => {} };

/** The bytes of a binary message, whatever form the runtime gives it. */
function bytes(data: unknown): Uint8Array | undefined {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data))
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	return undefined;
}

/**
 * The file channel of ADR 0003 on `connection`: negotiated out of band with id 2 on both sides, so that Trystero
 * keeps its own channel, ordered, and with binary messages as array buffers.
 */
export function wire(connection: RTCPeerConnection, flow: Flow): Line {
	const channel = connection.createDataChannel("sf-data", {
		negotiated: true,
		id: 2,
		ordered: true,
	});
	channel.binaryType = "arraybuffer";
	channel.bufferedAmountLowThreshold = flow.low;
	let events = silent;
	let closed = false;
	let opened: (value: boolean) => void = () => {};
	const open = new Promise<boolean>((resolve) => {
		opened = resolve;
	});
	const end = () => {
		if (closed) return;
		closed = true;
		opened(false);
		if (channel.readyState !== "closed") channel.close();
		events.close();
	};
	channel.onopen = () => opened(true);
	if (channel.readyState === "open") opened(true);
	channel.onclose = end;
	channel.onmessage = ({ data }) => {
		if (closed) return;
		if (typeof data === "string") events.message(data);
		else {
			const part = bytes(data);
			if (part) events.message(part);
		}
	};
	channel.onbufferedamountlow = () => {
		if (!closed) events.low();
	};
	return {
		open,
		end,
		buffered: () => channel.bufferedAmount,
		send(data) {
			if (closed || channel.readyState !== "open") return;
			if (typeof data === "string") channel.send(data);
			else channel.send(data);
		},
		listen(next) {
			events = next;
		},
	};
}
