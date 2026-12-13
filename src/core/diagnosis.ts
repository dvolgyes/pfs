/**
 * Connection diagnosis: what one WebRTC attempt found, and a plain explanation of it.
 * The facts hold candidate kinds and yes/no answers only; addresses stay with the watcher.
 */

export const kinds = ["host", "srflx", "prflx", "relay"] as const;
export type Kind = (typeof kinds)[number];

export interface Candidate {
	readonly kind: Kind;
	readonly address: string;
}

export type Path = "private" | "internet" | "relay";

export type State =
	| "new"
	| "checking"
	| "connected"
	| "completed"
	| "disconnected"
	| "failed";

/** One connection attempt that the other device answered through the relays. */
export interface Attempt {
	readonly id: number;
	/** The last ICE state before any close, so that a closed attempt keeps its result. */
	readonly state: State;
	readonly open: boolean;
	readonly local: readonly Kind[];
	readonly remote: readonly Kind[];
	/** Whether both devices showed the same public address; absent when one of them showed none. */
	readonly together?: boolean;
	readonly path?: Path;
}

const address = /^[0-9A-Za-z.:-]{1,253}$/;

const names: Readonly<Record<Kind, string>> = {
	host: "local address",
	srflx: "public address",
	prflx: "address learned during the checks",
	relay: "relay server",
};

const routes: Readonly<Record<Path, string>> = {
	private: "private network",
	internet: "internet",
	relay: "relay server",
};

/** A candidate from a kind and an address of unknown origin, or undefined when either is not valid. */
export function checked(kind: unknown, host: unknown): Candidate | undefined {
	const known = kinds.find((item) => item === kind);
	if (known === undefined || typeof host !== "string" || !address.test(host))
		return undefined;
	return { kind: known, address: host };
}

/** Reads an ICE candidate line, with or without the SDP `a=` prefix; anything else gives undefined. */
export function candidate(text: string): Candidate | undefined {
	const line = text.startsWith("a=") ? text.slice(2) : text;
	if (!line.startsWith("candidate:")) return undefined;
	const tokens = line.split(" ");
	return tokens[6] === "typ" ? checked(tokens[7], tokens[4]) : undefined;
}

function four(text: string): number[] | undefined {
	const parts = text.split(".");
	if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part)))
		return undefined;
	const bytes = parts.map(Number);
	return bytes.every((byte) => byte <= 255) ? bytes : undefined;
}

function six(text: string): number[] | undefined {
	const halves = text.split("::");
	if (halves.length > 2) return undefined;
	const split = (part: string | undefined) =>
		part === undefined || part === "" ? [] : part.split(":");
	const front = split(halves[0]);
	const back = split(halves[1]);
	const fill = halves.length === 2 ? 8 - front.length - back.length : 0;
	const all = [...front, ...Array<string>(fill).fill("0"), ...back];
	if (all.length !== 8 || fill < 0 || (halves.length === 2 && fill < 1))
		return undefined;
	if (!all.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group))) return undefined;
	return all.map((group) => Number.parseInt(group, 16));
}

function closed(host: string): boolean {
	if (host.endsWith(".local")) return true;
	const v4 = four(host);
	if (v4 !== undefined) {
		const [a = 0, b = 0] = v4;
		return (
			a === 10 ||
			a === 127 ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 169 && b === 254) ||
			(a === 100 && b >= 64 && b <= 127)
		);
	}
	const v6 = six(host);
	if (v6 === undefined) return false;
	const first = v6[0] ?? 0;
	const loop = v6.slice(0, 7).every((group) => group === 0) && v6[7] === 1;
	return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || loop;
}

/** The network that an address belongs to: the IPv4 address itself, or the /64 prefix of an IPv6 one. */
function network(host: string): string | undefined {
	if (four(host) !== undefined) return host;
	return six(host)?.slice(0, 4).join(":");
}

/**
 * How the chosen pair carries the data: inside a private network, across the internet, or through a relay.
 * Undefined when a `.local` name hides an address that a public one meets, because that pair can be either.
 */
export function path(local: Candidate, remote: Candidate): Path | undefined {
	if (local.kind === "relay" || remote.kind === "relay") return "relay";
	if (closed(local.address) && closed(remote.address)) return "private";
	if (local.address.endsWith(".local") || remote.address.endsWith(".local"))
		return undefined;
	const near =
		six(local.address) !== undefined &&
		network(local.address) === network(remote.address);
	return near ? "private" : "internet";
}

/** Whether both sides showed the same public address, or undefined when one side showed none. */
export function together(
	local: readonly Candidate[],
	remote: readonly Candidate[],
): boolean | undefined {
	const outward = (list: readonly Candidate[]) =>
		new Set(
			list
				.filter((item) => item.kind === "srflx")
				.map((item) => network(item.address))
				.filter((item) => item !== undefined),
		);
	const mine = outward(local);
	const theirs = outward(remote);
	if (mine.size === 0 || theirs.size === 0) return undefined;
	return [...mine].some((item) => theirs.has(item));
}

const reachable = (list: readonly Kind[]) =>
	list.includes("srflx") || list.includes("relay");

function failure(attempt: Attempt): string {
	const lead = "The direct connection failed.";
	if (!reachable(attempt.local))
		return `${lead} This device found no public address: its network blocks UDP, or the STUN servers cannot be reached. Try another network, or mobile data on one device.`;
	if (!reachable(attempt.remote))
		return `${lead} The other device found no public address: its network blocks UDP, or the STUN servers cannot be reached. Try another network on that device, or mobile data.`;
	if (attempt.together === true)
		return `${lead} Both devices seem to be behind the same router, but they cannot reach each other. Guest Wi-Fi, client isolation or a VPN often causes this. Turn off the VPN, or use the main Wi-Fi network.`;
	return `${lead} The two networks do not allow a direct connection, for example because a router gives each connection a new port. Try mobile data on one device.`;
}

function linked(attempt: Attempt): string {
	if (attempt.path === "private")
		return "Connected directly on a private network: the same local network, or a VPN.";
	if (attempt.path === "internet")
		return "Connected directly over the internet.";
	if (attempt.path === "relay") return "Connected through a relay server.";
	return "Connected directly.";
}

/** One plain sentence or a few about the attempt, or about the lack of one. */
export function explain(attempt: Attempt | undefined): string {
	if (attempt === undefined)
		return "No connection attempt yet: the other device has not answered through the relays. Check that both devices use the same key.";
	switch (attempt.state) {
		case "failed":
			return failure(attempt);
		case "connected":
		case "completed":
			return attempt.open
				? linked(attempt)
				: `${linked(attempt)} The connection is now closed.`;
		default:
			if (!attempt.open)
				return "The connection closed before the devices could connect directly.";
			return attempt.state === "disconnected"
				? "The direct connection is interrupted. The devices try to restore it."
				: "The devices are trying to connect directly.";
	}
}

/** Label and value pairs for a debug view; none without an attempt. */
export function facts(
	attempt: Attempt | undefined,
): readonly (readonly [string, string])[] {
	if (attempt === undefined) return [];
	const list = (items: readonly Kind[]) =>
		items.length === 0 ? "none" : items.map((kind) => names[kind]).join(", ");
	const same =
		attempt.together === undefined
			? "unknown"
			: attempt.together
				? "yes"
				: "no";
	return [
		["This device", list(attempt.local)],
		["Other device", list(attempt.remote)],
		["Same public address", same],
		[
			"Path",
			attempt.path === undefined ? "not chosen yet" : routes[attempt.path],
		],
		["State", attempt.open ? attempt.state : `${attempt.state}, closed`],
		["Attempt", String(attempt.id)],
	];
}

const rank: Readonly<Record<State, number>> = {
	connected: 4,
	completed: 4,
	new: 3,
	checking: 3,
	disconnected: 2,
	failed: 1,
};

/** The attempt to show: an open one first, then the best state, then the newest. */
export function pick(attempts: readonly Attempt[]): Attempt | undefined {
	return [...attempts].sort(
		(one, two) =>
			Number(two.open) - Number(one.open) ||
			rank[two.state] - rank[one.state] ||
			two.id - one.id,
	)[0];
}

/** A note handler that keeps the last note of each attempt and calls `show` with the one that `pick` chooses. */
export function follow(
	show: (attempt: Attempt) => void,
): (attempt: Attempt) => void {
	const attempts = new Map<number, Attempt>();
	return (attempt) => {
		attempts.set(attempt.id, attempt);
		const chosen = pick([...attempts.values()]);
		if (chosen !== undefined) show(chosen);
	};
}
