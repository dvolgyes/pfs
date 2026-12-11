import { load } from "./backends.mjs";

/**
 * Spike S6: checks the members of each backend that Trystero's initiator path depends on,
 * one backend per process run. Usage: node spikes/s6/probe.mjs NAME
 */

const name = process.argv[2];
const RTC = await load(name);
const pc = new RTC({ iceServers: [] });
const seen = [];
pc.onnegotiationneeded = () => seen.push("onnegotiationneeded");
pc.addEventListener?.("negotiationneeded", () =>
	seen.push("negotiationneeded event"),
);
pc.addEventListener?.("icegatheringstatechange", () =>
	seen.push(`gathering ${pc.iceGatheringState}`),
);
pc.onicecandidate = (e) =>
	seen.push(`candidate ${e.candidate ? "some" : "null"}`);
const channel = pc.createDataChannel("data");
const own = pc.createDataChannel("own", { negotiated: true, id: 2 });
await new Promise((r) => setTimeout(r, 300));
const report = {
	name,
	addEventListener: typeof pc.addEventListener,
	removeEventListener: typeof pc.removeEventListener,
	signalingState: pc.signalingState,
	channel: [
		channel.readyState,
		typeof channel.addEventListener,
		channel.binaryType,
	],
	own: [own.id, own.negotiated, own.readyState],
	bufferedAmountLowThreshold: typeof own.bufferedAmountLowThreshold,
	sctp: pc.sctp ? { maxMessageSize: pc.sctp.maxMessageSize } : null,
};
const r1 = await pc.setLocalDescription().then(
	() => "ok",
	(e) => `error ${e.message}`,
);
report.implicitOffer = r1;
report.localType = pc.localDescription?.type;
report.localHasSdp = Boolean(pc.localDescription?.sdp);
await new Promise((r) => setTimeout(r, 1500));
report.gathering = pc.iceGatheringState;
report.hostCandidates = (
	pc.localDescription?.sdp.match(/typ host/g) ?? []
).length;
report.events = seen;
pc.close();
process.stdout.write(`${JSON.stringify(report)}\n`);
setTimeout(() => process.exit(0), 200);
