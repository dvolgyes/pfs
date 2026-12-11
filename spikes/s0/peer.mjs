import { setTimeout as sleep } from "node:timers/promises";
import { RTCPeerConnection } from "werift";
import { joinRoom } from "./composite.mjs";

/**
 * Spike S0: one peer process. It joins a room through the composite strategy on werift, reports events as JSON
 * lines on stdout, leaves, and then returns without `process.exit`, so a handle that survives `leave()` keeps the
 * process alive and the runner sees it.
 */

const spec = JSON.parse(process.argv[2]);
const started = Date.now();
const made = [];

class Counted extends RTCPeerConnection {
	constructor(...args) {
		super(...args);
		made.push(this);
	}
}

const emit = (event, data = {}) =>
	process.stdout.write(
		`${JSON.stringify({ event, label: spec.label, ms: Date.now() - started, ...data })}\n`,
	);

const connected = () =>
	made.filter((pc) => pc.connectionState === "connected").length;

const room = joinRoom(
	{
		appId: "peer-file-send-spike",
		password: spec.room,
		relays: spec.relays,
		rtcPolyfill: Counted,
		rtcConfig: { iceServers: [] },
		identity: "none",
		maxReceiveBytes: 8192,
		relayConfig: { warnOnRelayFailure: false },
		...(spec.maxUsers === undefined ? {} : { maxUsers: spec.maxUsers }),
	},
	spec.room,
);

const joined = Promise.withResolvers();
const failed = Promise.withResolvers();
let joins = 0;
let leaves = 0;
let messages = 0;

const ping = room.makeAction("ping");
ping.onMessage((data, { peerId }) => {
	messages += 1;
	emit("message", { peerId, data });
});
room.onError((error) => {
	emit("error", { code: error.code, message: error.message });
	failed.resolve(error.code);
});
room.onPeerJoin(({ peerId }) => {
	joins += 1;
	emit("join", { peerId, iceServers: made[0]?.config?.iceServers });
	ping.send(spec.label, { target: peerId });
	joined.resolve();
});
room.onPeerLeave(({ peerId }) => {
	leaves += 1;
	emit("leave", { peerId });
});

const outcome = await Promise.race([
	joined.promise.then(() => "joined"),
	failed.promise,
	sleep(spec.wait, "timeout", { ref: false }),
]);
if (outcome === "joined") await sleep(spec.hold);
emit("steady", {
	outcome,
	joins,
	leaves,
	messages,
	peers: Object.keys(room.getPeers()).length,
	made: made.length,
	connected: connected(),
});
if (spec.stay) await sleep(spec.stay);
await room.leave();
emit("left", { connected: connected() });
await sleep(spec.linger);
emit("done", { handles: process.getActiveResourcesInfo() });
