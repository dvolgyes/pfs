import { joinRoom } from "./composite.mjs";
import {
	actionReceiver,
	actionSender,
	ownReceiver,
	ownSender,
} from "./transfer.mjs";

/** Spike S1/S2: the browser peer of a transfer; it runs the same transfer functions as the werift peer. */

const spec = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const room = joinRoom(
	{
		appId: "peer-file-send-spike",
		password: spec.room,
		relays: spec.relays,
		rtcConfig: { iceServers: [] },
		identity: "none",
		maxReceiveBytes: 2 * 1024 * 1024,
		relayConfig: { warnOnRelayFailure: false },
	},
	spec.room,
);

const errors = [];
const left = Promise.withResolvers();
room.onError((error) => errors.push(error.code));
room.onPeerLeave(() => left.resolve(true));

room.onPeerJoin(async ({ peerId }) => {
	const connection = room.getPeers()[peerId].connection;
	let renegotiations = 0;
	connection.addEventListener("negotiationneeded", () => {
		renegotiations += 1;
	});
	const own = spec.path === "own";
	const result = await (spec.role === "send"
		? own
			? ownSender(connection, spec)
			: actionSender(room, peerId, spec)
		: own
			? ownReceiver(connection, spec)
			: actionReceiver(room, spec));
	const stats = [...(await connection.getStats()).values()];
	const pair = stats.find(
		(stat) => stat.type === "candidate-pair" && stat.nominated,
	);
	const type = (id) =>
		stats.find((stat) => stat.id === id)?.candidateType ?? null;
	const stillThere = Object.keys(room.getPeers()).length;
	const leftFirst =
		spec.role === "send" ||
		(await Promise.race([
			left.promise,
			new Promise((resolve) => setTimeout(resolve, 10_000, false)),
		]));
	await room.leave();
	window.result = {
		role: spec.role,
		...result,
		renegotiations,
		leftFirst,
		stillThere,
		errors,
		candidates: pair && [
			type(pair.localCandidateId),
			type(pair.remoteCandidateId),
		],
	};
});
