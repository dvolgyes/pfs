import assert from "node:assert/strict";
import { Socket } from "node:dgram";
import { test } from "node:test";
import { backends } from "../../src/cli/backend.ts";
import { rtcConfig } from "../../src/p2p/config.ts";

test("werift with no STUN server sends no UDP packet to a STUN port, not even to its built-in default", async (t) => {
	const ports: number[] = [];
	const send = Socket.prototype.send;
	t.mock.method(
		Socket.prototype,
		"send",
		function (this: Socket, ...args: Parameters<Socket["send"]>) {
			const port = args.find((arg) => typeof arg === "number" && arg > 1023);
			if (typeof port === "number") ports.push(port);
			return send.apply(this, args);
		},
	);
	const Peer = await backends.werift();
	const pc = new Peer(rtcConfig([]));
	t.after(() => pc.close());
	const gathered = new Promise<void>((done) => {
		pc.addEventListener("icegatheringstatechange", () => {
			if (pc.iceGatheringState === "complete") done();
		});
	});
	pc.createDataChannel("probe");
	await pc.setLocalDescription(await pc.createOffer());
	await gathered;
	assert.deepEqual(
		ports.filter((port) => port === 3478 || port === 19302),
		[],
	);
});
