import type { MessageAction, Room } from "@trystero-p2p/core";
import type { Attempt } from "../core/diagnosis.ts";
import { appId, roomName } from "../core/id.ts";
import {
	type Control,
	control,
	limits,
	type Role,
	version,
} from "../core/protocol.ts";
import { type Relays, rtcConfig } from "./config.ts";
import { strategy } from "./signaling.ts";
import { watched } from "./watch.ts";

export interface Peer {
	readonly id: string;
	readonly connection: RTCPeerConnection;
	readonly send: (message: Control) => Promise<void>;
}

export interface Handlers {
	/**
	 * The pair is locked. The sender locks on the first valid receiver `hello`; the receiver locks on the first
	 * message after `hello` from a sender, so the sender alone decides which receiver it serves.
	 */
	readonly paired: (peer: Peer) => void;
	/** The partner left the room; the next valid peer can pair again. */
	readonly lost: (peer: Peer) => void;
	/** A valid control message from the partner, `hello` and `busy` excluded; the first one follows `paired`. */
	readonly control: (peer: Peer, message: Control) => void;
	/** A condition that the user should see; the session stays in the room. */
	readonly problem: (text: string) => void;
}

export interface Options {
	/** The canonical room ID; it is also the Trystero password. */
	readonly id: string;
	readonly role: Role;
	readonly relays: Relays;
	readonly stun: readonly string[];
	readonly polyfill?: typeof RTCPeerConnection;
	/** Called when a connection attempt that the other device answered changes; see `watched`. */
	readonly watch?: (attempt: Attempt) => void;
	readonly handlers: Handlers;
}

export interface Session {
	readonly leave: () => Promise<void>;
}

const other = { sender: "receiver", receiver: "sender" } as const;

/**
 * How long a same-role `hello` waits before it counts as a role conflict: in a room with a third peer, two
 * receivers also meet each other, and the sender's message or `busy` decides.
 */
const grace = 3000;

/**
 * A session without a partner leaves and joins the room again after `first` ms, and then after twice the last wait,
 * up to `max` ms. A leave releases the relay sockets, so the new join opens fresh ones: Trystero 0.27 never
 * replaces a half-open tracker or Nostr socket, and replaces an MQTT one only after about 90 s.
 */
const rejoin = { first: 10_000, max: 60_000 };

interface Joined {
	readonly room: Room;
	readonly action: MessageAction<Control>;
}

/**
 * Joins the room of `id` and holds the pair lock: the sender serves the first receiver whose `hello` is valid and
 * answers `busy` to every other one until the partner leaves.
 */
export async function open(options: Options): Promise<Session> {
	const { role, handlers } = options;
	const rtc = options.watch
		? watched(options.polyfill ?? RTCPeerConnection, options.watch)
		: options.polyfill;
	const config = {
		appId,
		password: options.id,
		relays: options.relays,
		rtcConfig: rtcConfig(options.stun),
		...(rtc ? { rtcPolyfill: rtc } : {}),
		identity: "none",
		maxReceiveBytes: limits.control,
		relayConfig: { warnOnRelayFailure: false },
	} as const;
	const name = await roomName(options.id);
	const greeted = new Set<string>();
	let partner: Peer | undefined;
	let conflict: ReturnType<typeof setTimeout> | undefined;
	let refused = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let wait = rejoin.first;
	let moving: Promise<void> | undefined;
	let left = false;

	/** Sends without waiting: a peer that left before the message went out needs no answer. */
	const post = (message: Control, target: string) => {
		current.action.send(message, { target }).catch(() => {});
	};
	const lock = (id: string): Peer | undefined => {
		const { room, action } = current;
		const connection = room.getPeers()[id]?.connection;
		if (!connection) return undefined;
		clearTimeout(timer);
		wait = rejoin.first;
		partner = {
			id,
			connection,
			send: (message) => action.send(message, { target: id }),
		};
		handlers.paired(partner);
		return partner;
	};
	const alone = () => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			greeted.clear();
			moving = current.room
				.leave()
				.catch((error: unknown) =>
					handlers.problem(`Leaving the room failed: ${String(error)}`),
				)
				.then(() => {
					moving = undefined;
					if (left) return;
					current = enter();
					wait = Math.min(rejoin.max, wait * 2);
					alone();
				});
		}, wait);
	};
	const busy = () => {
		if (refused) return;
		refused = true;
		handlers.problem(
			`Another ${role} is already connected to the ${other[role]}.`,
		);
	};
	const greet = (message: Control & { type: "hello" }, from: string) => {
		if (message.version !== version) {
			handlers.problem(
				`The other peer speaks protocol version ${message.version}, this one speaks ${version}; update both.`,
			);
			return;
		}
		if (message.role === role) {
			conflict ??= setTimeout(() => {
				if (!partner && !refused)
					handlers.problem(
						`Both peers are ${role}s: one side must send and the other must receive.`,
					);
			}, grace);
			return;
		}
		greeted.add(from);
		if (role === "receiver" || partner?.id === from) return;
		if (partner) post({ type: "busy" }, from);
		else lock(from);
	};
	const receive = (message: Control, from: string) => {
		if (partner?.id === from) {
			if (message.type !== "busy") handlers.control(partner, message);
			else {
				partner = undefined;
				busy();
				alone();
			}
		} else if (message.type === "busy") {
			if (!partner) busy();
		} else if (role === "receiver" && greeted.has(from)) {
			if (partner) post({ type: "busy" }, from);
			else {
				const locked = lock(from);
				if (locked) handlers.control(locked, message);
			}
		}
	};

	const enter = (): Joined => {
		const room = strategy()(config, name);
		const action = room.makeAction<Control>("ctl");
		const joined = { room, action };
		const live = () => current === joined && moving === undefined;
		room.onPeerJoin(({ peerId }) => {
			if (live()) post({ type: "hello", version, role }, peerId);
		});
		room.onPeerLeave(({ peerId }) => {
			if (!live()) return;
			greeted.delete(peerId);
			if (partner?.id !== peerId) return;
			const gone = partner;
			partner = undefined;
			handlers.lost(gone);
			alone();
		});
		action.onMessage((data, { peerId }) => {
			if (!live()) return;
			const message = control(data);
			if (message?.type === "hello") greet(message, peerId);
			else if (message) receive(message, peerId);
		});
		room.onError((error) => {
			if (live() && error.code === "relay-failed")
				handlers.problem(`No relay could be reached: ${error.message}`);
		});
		return joined;
	};

	let current = enter();
	alone();
	return {
		leave: () => {
			left = true;
			clearTimeout(conflict);
			clearTimeout(timer);
			return moving ?? current.room.leave();
		},
	};
}
