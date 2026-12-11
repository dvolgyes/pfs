/**
 * Spike S6: the Node WebRTC backends under test, each loaded only when chosen.
 * Each entry resolves to an `RTCPeerConnection` class with the members that the transfer code uses;
 * an adapter adds a standard member that its library lacks.
 */
export const backends = {
	werift: async () => (await import("werift")).RTCPeerConnection,
	ndc: async () =>
		(await import("node-datachannel/polyfill")).RTCPeerConnection,
	wrtc: async () => adaptWrtc((await import("@roamhq/wrtc")).default),
	wn: async () => (await import("@webrtc-node/webrtc")).RTCPeerConnection,
	poly: async () => (await import("webrtc-polyfill")).RTCPeerConnection,
};

/** Returns the backend class for `name`, or throws with the known names. */
export async function load(name) {
	const backend = backends[name];
	if (!backend)
		throw new Error(
			`unknown backend ${name}; known: ${Object.keys(backends).join(", ")}`,
		);
	return backend();
}

/**
 * wrtc lacks `setLocalDescription()` without an argument and the `bufferedamountlow` event.
 * The event is emulated by polling `bufferedAmount` every 2 ms while it is above the threshold.
 */
function adaptWrtc({ RTCPeerConnection }) {
	return class extends RTCPeerConnection {
		constructor(config) {
			super(config);
			this.addEventListener("datachannel", ({ channel }) => lowEvents(channel));
		}

		async setLocalDescription(description) {
			if (description) return super.setLocalDescription(description);
			const made =
				this.signalingState === "have-remote-offer"
					? await this.createAnswer()
					: await this.createOffer();
			return super.setLocalDescription(made);
		}

		createDataChannel(label, init) {
			return lowEvents(super.createDataChannel(label, init));
		}
	};
}

function lowEvents(channel) {
	let threshold = channel.bufferedAmountLowThreshold ?? 0;
	let timer = null;
	const send = channel.send.bind(channel);
	Object.defineProperty(channel, "bufferedAmountLowThreshold", {
		get: () => threshold,
		set: (value) => {
			threshold = value;
		},
	});
	channel.send = (data) => {
		send(data);
		if (timer || channel.bufferedAmount <= threshold) return;
		timer = setInterval(() => {
			if (channel.readyState !== "open") {
				clearInterval(timer);
				timer = null;
			} else if (channel.bufferedAmount <= threshold) {
				clearInterval(timer);
				timer = null;
				channel.dispatchEvent({ type: "bufferedamountlow", target: channel });
			}
		}, 2);
	};
	return channel;
}
