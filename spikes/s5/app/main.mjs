import { joinRoom } from "./composite.mjs";

/** Spike S5: join the room named in the URL fragment and record what happens in `window.state`. */

const state = window.state;
const params = new URLSearchParams(location.hash.slice(1));
const label = params.get("label");

const room = joinRoom(
	{
		appId: "peer-file-send-spike",
		password: params.get("room"),
		relays: JSON.parse(params.get("relays")),
		rtcConfig: { iceServers: [] },
		identity: "none",
		maxReceiveBytes: 8192,
		relayConfig: { warnOnRelayFailure: false },
	},
	params.get("room"),
);

const ping = room.makeAction("ping");
ping.onMessage((data) => state.messages.push(data));
room.onError((error) => state.errors.push(`${error.code}: ${error.message}`));
room.onPeerJoin(({ peerId }) => {
	state.joins += 1;
	ping.send(label, { target: peerId });
});
window.leave = () => room.leave();
state.loaded = true;
document.querySelector("#status").textContent = "joined the room";
