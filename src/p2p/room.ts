import type {
	MessageAction,
	Room as Trystero,
	UserIdentity,
} from "@trystero-p2p/core";
import type { Attempt } from "../core/diagnosis.ts";
import { roomName } from "../core/id.ts";
import { type Relays, rtcConfig } from "./config.ts";
import { strategy } from "./signaling.ts";
import { watched } from "./watch.ts";

export {
	createUserIdentity as createIdentity,
	exportUserIdentity as exportIdentity,
	importUserIdentity as importIdentity,
} from "@trystero-p2p/core";

/** A Trystero user key pair; its `userId` is a digest of the public key. */
export type Identity = UserIdentity;

/** A peer in the room, with its own connection and its own control messages. */
export interface Link<M> {
	readonly id: string;
	readonly connection: RTCPeerConnection;
	readonly send: (message: M) => Promise<void>;
}

export interface Events {
	/**
	 * A peer joined the room; its connection is ready for data channels. `user` is its Trystero user ID, which the
	 * identity handshake verified against the connection.
	 */
	readonly join: (id: string, user: string) => void;
	/** A peer left the room, or the room was joined again without it. */
	readonly leave: (id: string) => void;
	/** A control message, not yet validated: the caller reads it with its own validator. */
	readonly message: (id: string, data: unknown) => void;
	/** A condition that the user should see; the room stays joined. */
	readonly problem: (text: string) => void;
}

export interface Options {
	/** The canonical room ID; it is also the Trystero password. */
	readonly id: string;
	/** The Trystero application ID: rooms of different applications never meet, even with the same ID. */
	readonly app: string;
	readonly relays: Relays;
	readonly stun: readonly string[];
	readonly polyfill?: typeof RTCPeerConnection;
	/** Called when a connection attempt that the other device answered changes; see `watched`. */
	readonly watch?: (attempt: Attempt) => void;
	/** The largest control message that a peer may send, in bytes. */
	readonly limit: number;
	/** The user key of this member; without it, Trystero makes a new one for each join. */
	readonly identity?: Identity;
	readonly events: Events;
}

export interface Room<M> {
	/** The peer `id`, while it is in the room. */
	readonly link: (id: string) => Link<M> | undefined;
	/** Sends without waiting: a peer that left before the message went out needs no answer. */
	readonly post: (message: M, id: string) => void;
	/** Stops the rejoin timer: a caller holds the room while it has the peers it needs. */
	readonly hold: () => void;
	/** Starts the rejoin timer again with the current wait; a `hold` resets the wait to its first value. */
	readonly release: () => void;
	readonly leave: () => Promise<void>;
}

/**
 * A released room leaves and joins again after `first` ms, and then after twice the last wait, up to `max` ms. A
 * leave releases the relay sockets, so the new join opens fresh ones: Trystero 0.27 never replaces a half-open
 * tracker or Nostr socket, and replaces an MQTT one only after about 90 s.
 */
const rejoin = { first: 10_000, max: 60_000 };

interface Joined<M> {
	readonly room: Trystero;
	readonly action: MessageAction<M>;
}

/**
 * Joins the room of `id` with any number of peers, over one control action. The room has no policy about peers: the
 * caller decides whom to greet, serve or refuse. A new room starts released.
 */
export async function join<M>(options: Options): Promise<Room<M>> {
	const { events } = options;
	const rtc = options.watch
		? watched(options.polyfill ?? RTCPeerConnection, options.watch)
		: options.polyfill;
	const config = {
		appId: options.app,
		password: options.id,
		relays: options.relays,
		rtcConfig: rtcConfig(options.stun),
		...(rtc ? { rtcPolyfill: rtc } : {}),
		identity: options.identity ?? "none",
		maxReceiveBytes: options.limit,
		relayConfig: { warnOnRelayFailure: false },
	} as const;
	const name = await roomName(options.id);
	const known = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let wait = rejoin.first;
	let moving: Promise<void> | undefined;
	let left = false;

	const release = () => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			const gone = [...known];
			known.clear();
			for (const id of gone) events.leave(id);
			moving = current.room
				.leave()
				.catch((error: unknown) =>
					events.problem(`Leaving the room failed: ${String(error)}`),
				)
				.then(() => {
					moving = undefined;
					if (left) return;
					current = enter();
					wait = Math.min(rejoin.max, wait * 2);
					release();
				});
		}, wait);
	};

	const enter = (): Joined<M> => {
		const room = strategy()(config, name);
		const action = room.makeAction<M>("ctl" as never);
		const joined = { room, action };
		const live = () => current === joined && moving === undefined;
		room.onPeerJoin(({ peerId, userId }) => {
			if (!live()) return;
			known.add(peerId);
			events.join(peerId, userId);
		});
		room.onPeerLeave(({ peerId }) => {
			if (!live()) return;
			known.delete(peerId);
			events.leave(peerId);
		});
		action.onMessage((data, { peerId }) => {
			if (live()) events.message(peerId, data);
		});
		room.onError((error) => {
			if (live() && error.code === "relay-failed")
				events.problem(`No relay could be reached: ${error.message}`);
		});
		return joined;
	};

	let current = enter();
	release();
	return {
		link: (id) => {
			const { room, action } = current;
			const connection = room.getPeers()[id]?.connection;
			if (!connection) return undefined;
			return {
				id,
				connection,
				send: (message) => action.send(message, { target: id }),
			};
		},
		post: (message, id) => {
			current.action.send(message, { target: id }).catch(() => {});
		},
		hold: () => {
			clearTimeout(timer);
			wait = rejoin.first;
		},
		release,
		leave: () => {
			left = true;
			clearTimeout(timer);
			return moving ?? current.room.leave();
		},
	};
}
