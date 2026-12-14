import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { generate, type Packet, parser } from "mqtt-packet";
import { type RawData, type WebSocket, WebSocketServer } from "ws";

/**
 * Local signaling servers for tests: WebTorrent trackers, Nostr relays and MQTT brokers on one loopback port.
 * Each relay has its own URL path, and a message passes only between sockets of the same relay URL, so no message
 * leaves the machine. The hub keeps only what a protocol needs to route a message; it never reads a session
 * description.
 */

export const kinds = ["tracker", "nostr", "mqtt"] as const;
export type Kind = (typeof kinds)[number];

export interface Stats {
	/** Sockets that the relay accepted since the start. */
	readonly opened: number;
	/** Sockets that are open now, silenced ones included. */
	readonly open: number;
	/** Messages that the relay read from sockets that were not silenced. */
	readonly received: number;
}

interface Socket {
	readonly kind: Kind;
	readonly relay: string;
	readonly ws: WebSocket;
	/** A dead socket looks open to its client, but nothing passes in either direction (a half-open socket). */
	dead: boolean;
}

interface Subscription {
	readonly kinds: readonly unknown[];
	readonly topics: readonly unknown[];
}

export class RelayHub {
	readonly #server: WebSocketServer;
	readonly #origin: string;
	readonly #count: number;
	readonly #stats = new Map<string, Stats>();
	readonly #sockets = new Set<Socket>();
	/** Tracker: the latest socket of each peer ID, by relay URL and info hash. */
	readonly #swarms = new Map<string, Map<string, Socket>>();
	/** Nostr: the subscriptions of each socket, by subscription ID. */
	readonly #subscriptions = new Map<Socket, Map<string, Subscription>>();
	/** MQTT: the topics that each socket subscribed to. */
	readonly #topics = new Map<Socket, Set<string>>();

	private constructor(server: WebSocketServer, count: number) {
		const { port } = server.address() as AddressInfo;
		this.#server = server;
		this.#origin = `ws://127.0.0.1:${port}`;
		this.#count = count;
		for (const kind of kinds)
			for (const url of this.urls(kind))
				this.#stats.set(url, { opened: 0, open: 0, received: 0 });
		server.on("connection", (ws, request) =>
			this.#accept(ws, this.#origin + (request.url ?? "")),
		);
	}

	/** Starts a hub with `count` relays of each kind on a free loopback port. */
	static async start(count = 2): Promise<RelayHub> {
		const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
		await once(server, "listening");
		return new RelayHub(server, count);
	}

	/** The relay URLs of one kind. */
	urls(kind: Kind): string[] {
		return Array.from(
			{ length: this.#count },
			(_, index) => `${this.#origin}/${kind}/${index}`,
		);
	}

	stats(url: string): Stats {
		const stats = this.#stats.get(url);
		if (!stats) throw new Error(`unknown relay URL: ${url}`);
		return stats;
	}

	/** The open sockets of one relay stop passing messages, as after a network change; new sockets work. */
	silence(url: string): void {
		this.stats(url);
		for (const socket of this.#sockets)
			if (socket.relay === url) socket.dead = true;
	}

	/** Drops every socket and frees the port. */
	async close(): Promise<void> {
		for (const ws of this.#server.clients) ws.terminate();
		this.#server.close();
		await once(this.#server, "close");
	}

	#add(url: string, change: Partial<Stats>): void {
		const stats = this.stats(url);
		this.#stats.set(url, {
			opened: stats.opened + (change.opened ?? 0),
			open: stats.open + (change.open ?? 0),
			received: stats.received + (change.received ?? 0),
		});
	}

	#accept(ws: WebSocket, relay: string): void {
		const kind = kinds.find((kind) => this.urls(kind).includes(relay));
		ws.on("error", () => ws.terminate());
		if (!kind) {
			ws.close(1008, "unknown relay");
			return;
		}
		const socket: Socket = { kind, relay, ws, dead: false };
		this.#sockets.add(socket);
		this.#add(relay, { opened: 1, open: 1 });
		ws.on("close", () => this.#close(socket));
		if (kind === "mqtt") {
			this.#acceptMqtt(socket);
			return;
		}
		ws.on("message", (message: RawData, binary: boolean) => {
			if (socket.dead || binary) return;
			const data = parse(message.toString());
			if (data === undefined) return;
			this.#add(relay, { received: 1 });
			if (kind === "tracker") this.#tracker(socket, data);
			else this.#nostr(socket, data);
		});
	}

	#close(socket: Socket): void {
		socket.dead = true;
		this.#sockets.delete(socket);
		this.#add(socket.relay, { open: -1 });
		this.#subscriptions.delete(socket);
		this.#topics.delete(socket);
		for (const [key, swarm] of this.#swarms) {
			for (const [peer, active] of swarm)
				if (active === socket) swarm.delete(peer);
			if (swarm.size === 0) this.#swarms.delete(key);
		}
	}

	/**
	 * MQTT 3.1.1 at QoS 0: CONNECT, SUBSCRIBE, UNSUBSCRIBE and PINGREQ are answered, and each PUBLISH passes to each
	 * socket that subscribed to its topic, also to the sender, as a public broker does. A malformed packet ends the
	 * connection.
	 */
	#acceptMqtt(socket: Socket): void {
		const topics = new Set<string>();
		this.#topics.set(socket, topics);
		const read = parser({ protocolVersion: 4 });
		read.on("error", () => socket.ws.terminate());
		read.on("packet", (packet: Packet) => {
			this.#add(socket.relay, { received: 1 });
			if (packet.cmd === "connect")
				sendMqtt(socket, {
					cmd: "connack",
					returnCode: 0,
					sessionPresent: false,
				});
			else if (packet.cmd === "pingreq") sendMqtt(socket, { cmd: "pingresp" });
			else if (packet.cmd === "subscribe") {
				for (const { topic } of packet.subscriptions) topics.add(topic);
				sendMqtt(socket, {
					cmd: "suback",
					messageId: packet.messageId,
					granted: packet.subscriptions.map(() => 0),
				});
			} else if (packet.cmd === "unsubscribe") {
				for (const topic of packet.unsubscriptions) topics.delete(topic);
				sendMqtt(socket, {
					cmd: "unsuback",
					messageId: packet.messageId,
					granted: [],
				});
			} else if (packet.cmd === "publish")
				for (const [target, subscribed] of this.#topics)
					if (target.relay === socket.relay && subscribed.has(packet.topic))
						sendMqtt(target, {
							cmd: "publish",
							topic: packet.topic,
							payload: packet.payload,
							qos: 0,
							retain: false,
							dup: false,
						});
		});
		socket.ws.on("message", (message: RawData, binary: boolean) => {
			if (!socket.dead && binary && Buffer.isBuffer(message))
				read.parse(message);
		});
	}

	/** The WebTorrent announce: register the peer, reply, and pass each offer to another peer, each answer to its peer. */
	#tracker(socket: Socket, data: unknown): void {
		if (!isRecord(data) || data.action !== "announce") return;
		const hash = data.info_hash;
		const peer = data.peer_id;
		if (typeof hash !== "string" || typeof peer !== "string") return;
		const key = JSON.stringify([socket.relay, hash]);
		const swarm = this.#swarms.get(key) ?? new Map<string, Socket>();
		this.#swarms.set(key, swarm);
		swarm.set(peer, socket);
		if (data.answer !== undefined) {
			const target = swarm.get(String(data.to_peer_id));
			if (target)
				send(target, {
					action: "announce",
					info_hash: hash,
					peer_id: peer,
					answer: data.answer,
					offer_id: data.offer_id,
				});
			return;
		}
		send(socket, {
			action: "announce",
			interval: 120,
			info_hash: hash,
			complete: swarm.size,
			incomplete: 0,
		});
		const others = [...swarm].filter(([id]) => id !== peer);
		const offers = Array.isArray(data.offers) ? data.offers : [];
		for (const [index, offer] of offers.entries()) {
			const target = others[index]?.[1];
			if (!target || !isRecord(offer)) continue;
			send(target, {
				action: "announce",
				info_hash: hash,
				peer_id: peer,
				offer: offer.offer,
				offer_id: offer.offer_id,
			});
		}
	}

	/** NIP-01: REQ stores a subscription, EVENT is confirmed and passed to each matching subscription, CLOSE ends one. */
	#nostr(socket: Socket, data: unknown): void {
		if (!Array.isArray(data)) return;
		const [type, ...rest] = data as unknown[];
		const subscriptions =
			this.#subscriptions.get(socket) ?? new Map<string, Subscription>();
		this.#subscriptions.set(socket, subscriptions);
		if (type === "REQ") {
			const [subId, ...filters] = rest;
			if (typeof subId !== "string") return;
			subscriptions.set(subId, {
				kinds: filters.flatMap((filter) =>
					isRecord(filter) && Array.isArray(filter.kinds) ? filter.kinds : [],
				),
				topics: filters.flatMap((filter) =>
					isRecord(filter) && Array.isArray(filter["#x"]) ? filter["#x"] : [],
				),
			});
			send(socket, ["EOSE", subId]);
		} else if (type === "CLOSE") {
			subscriptions.delete(String(rest[0]));
		} else if (type === "EVENT") {
			const event = rest[0];
			if (!isRecord(event) || !Array.isArray(event.tags)) return;
			send(socket, ["OK", event.id, true, ""]);
			const topic: unknown = event.tags.find(
				(tag) => Array.isArray(tag) && tag[0] === "x",
			)?.[1];
			for (const [target, list] of this.#subscriptions)
				for (const [subId, filter] of list)
					if (
						target.relay === socket.relay &&
						filter.kinds.includes(event.kind) &&
						filter.topics.includes(topic)
					)
						send(target, ["EVENT", subId, event]);
		}
	}
}

function send(socket: Socket, data: unknown): void {
	if (!socket.dead) socket.ws.send(JSON.stringify(data));
}

function sendMqtt(socket: Socket, packet: Packet): void {
	if (!socket.dead) socket.ws.send(generate(packet));
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
