import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";
import { monitorEventLoopDelay } from "node:perf_hooks";

const rcvbuf = Number(process.env.S2_RCVBUF ?? 0);
if (rcvbuf) {
	const create = dgram.createSocket;
	dgram.createSocket = (...args) => {
		const socket = create(...args);
		socket.once("listening", () => socket.setRecvBufferSize(rcvbuf));
		return socket;
	};
	syncBuiltinESMExports();
}

import { joinRoom } from "../s0/composite.mjs";
import { load } from "../s6/backends.mjs";
import {
	actionReceiver,
	actionSender,
	ownReceiver,
	ownSender,
} from "./transfer.mjs";

/**
 * Spike S1/S2: one werift peer. It joins the room, runs one transfer as sender or receiver on the given path,
 * and prints one JSON line with the counters and the peak resident set size of the process.
 */

const spec = JSON.parse(process.argv[2]);
const rtc = spec.rtc ?? "werift";
const RTCPeerConnection = await load(rtc);
const baseline = process.memoryUsage.rss();
const lag = monitorEventLoopDelay({ resolution: 20 });
lag.enable();
const stalls = [];
let tick = performance.now();
setInterval(() => {
	const now = performance.now();
	if (now - tick > 1000)
		stalls.push(`${Date.now()} blocked ${Math.round(now - tick)} ms`);
	tick = now;
}, 100).unref();
const probe = {};
const loop = () => ({
	maxMs: Math.round(lag.max / 1e6),
	p99Ms: Math.round(lag.percentile(99) / 1e6),
	stalls: stalls.slice(-10),
});
process.on("SIGTERM", () => {
	process.stdout.write(
		`${JSON.stringify({ role: spec.role, killed: true, ...probe.snapshot?.(), loop: loop() })}\n`,
	);
	process.exit(1);
});

const room = joinRoom(
	{
		appId: "peer-file-send-spike",
		password: spec.room,
		relays: spec.relays,
		rtcPolyfill: RTCPeerConnection,
		rtcConfig: { iceServers: [] },
		identity: "none",
		maxReceiveBytes: 2 * 1024 * 1024,
		relayConfig: { warnOnRelayFailure: false },
	},
	spec.room,
);

const errors = [];
let leaves = 0;
const left = Promise.withResolvers();
room.onError((error) => errors.push(error.code));
room.onPeerLeave(() => {
	leaves += 1;
	left.resolve();
});

const peerId = await new Promise((resolve) =>
	room.onPeerJoin(({ peerId }) => resolve(peerId)),
);
const connection = room.getPeers()[peerId].connection;
let renegotiations = 0;
connection.onNegotiationneeded?.subscribe(() => {
	renegotiations += 1;
});

const own = spec.path === "own";
const result = await (spec.role === "send"
	? own
		? ownSender(connection, { ...spec, probe })
		: actionSender(room, peerId, spec)
	: own
		? ownReceiver(connection, { ...spec, probe })
		: actionReceiver(room, spec));

const stillThere = Object.keys(room.getPeers()).length;
const leftFirst =
	spec.role === "send" ||
	(await Promise.race([
		left.promise.then(() => true),
		new Promise((resolve) => setTimeout(resolve, 10_000, false)),
	]));
await room.leave();
process.stdout.write(
	`${JSON.stringify({
		role: spec.role,
		rtc,
		...result,
		baselineMiB: Math.round(baseline / 2 ** 20),
		peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
		cpuMs: Math.round(
			(process.cpuUsage().user + process.cpuUsage().system) / 1000,
		),
		renegotiations,
		leaves,
		leftFirst,
		stillThere,
		errors,
		loop: loop(),
	})}\n`,
);
