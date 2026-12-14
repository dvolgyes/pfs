/**
 * The Node WebRTC libraries that the CLI can use, each loaded only when chosen.
 * `webrtc-node` (libdatachannel) is the default; werift is the pure-JavaScript reference and fallback.
 */
export const backends = {
	"webrtc-node": async () =>
		(await import("@webrtc-node/webrtc"))
			.RTCPeerConnection as unknown as typeof RTCPeerConnection,
	werift: async () => {
		const { RTCPeerConnection: Base } = await import("werift");
		/** werift asks stun.l.google.com when no STUN server is set; `--stun none` must mean none. */
		class Peer extends Base {
			constructor(config?: ConstructorParameters<typeof Base>[0]) {
				super({ ...config, iceUseDefaultStunServer: false });
			}
		}
		return Peer as unknown as typeof RTCPeerConnection;
	},
} as const;

export type Backend = keyof typeof backends;

export function backend(name: string): Backend | undefined {
	return Object.hasOwn(backends, name) ? (name as Backend) : undefined;
}
