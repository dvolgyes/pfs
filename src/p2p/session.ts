import type { Attempt } from "../core/diagnosis.ts";
import { appId } from "../core/id.ts";
import {
	type Control,
	control,
	limits,
	type Role,
	version,
} from "../core/protocol.ts";
import type { Relays } from "./config.ts";
import { join, type Link } from "./room.ts";

export type Peer = Link<Control>;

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
 * Joins the room of `id` and holds the pair lock: the sender serves the first receiver whose `hello` is valid and
 * answers `busy` to every other one until the partner leaves. The room is held while a partner exists.
 */
export async function open(options: Options): Promise<Session> {
	const { role, handlers } = options;
	const greeted = new Set<string>();
	let partner: Peer | undefined;
	let conflict: ReturnType<typeof setTimeout> | undefined;
	let refused = false;

	const lock = (id: string): Peer | undefined => {
		const link = room.link(id);
		if (!link) return undefined;
		room.hold();
		partner = link;
		handlers.paired(partner);
		return partner;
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
		if (partner) room.post({ type: "busy" }, from);
		else lock(from);
	};
	const receive = (message: Control, from: string) => {
		if (partner?.id === from) {
			if (message.type !== "busy") handlers.control(partner, message);
			else {
				partner = undefined;
				busy();
				room.release();
			}
		} else if (message.type === "busy") {
			if (!partner) busy();
		} else if (role === "receiver" && greeted.has(from)) {
			if (partner) room.post({ type: "busy" }, from);
			else {
				const locked = lock(from);
				if (locked) handlers.control(locked, message);
			}
		}
	};

	const room = await join<Control>({
		id: options.id,
		app: appId,
		relays: options.relays,
		stun: options.stun,
		...(options.polyfill ? { polyfill: options.polyfill } : {}),
		...(options.watch ? { watch: options.watch } : {}),
		limit: limits.control,
		events: {
			join: (id) => room.post({ type: "hello", version, role }, id),
			leave: (id) => {
				greeted.delete(id);
				if (partner?.id !== id) return;
				const gone = partner;
				partner = undefined;
				handlers.lost(gone);
				room.release();
			},
			message: (id, data) => {
				const message = control(data);
				if (message?.type === "hello") greet(message, id);
				else if (message) receive(message, id);
			},
			problem: handlers.problem,
		},
	});
	return {
		leave: () => {
			clearTimeout(conflict);
			return room.leave();
		},
	};
}
