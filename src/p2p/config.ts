/**
 * Relay and STUN lists, adapted from opentrick `src/p2p/config.ts` and `src/call/ice.ts`.
 * The tool never falls back to Trystero's own lists, so this module alone decides which outside services see a peer.
 */

export type Result<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: string };

export const kinds = ["tracker", "nostr", "mqtt"] as const;
export type Kind = (typeof kinds)[number];
export type Relays = Readonly<Record<Kind, readonly string[]>>;

/** The public relays that passed the opentrick checks (opentrick ADR 0004). */
export const defaults: Relays = {
	tracker: [
		"wss://tracker.openwebtorrent.com",
		"wss://tracker.webtorrent.dev",
		"wss://open.ftorrent.com",
		"wss://tracker.novage.com.ua",
	],
	nostr: [
		"wss://nos.lol",
		"wss://relay.primal.net",
		"wss://relay.snort.social",
		"wss://nostr.mom",
		"wss://offchain.pub",
	],
	mqtt: [
		"wss://broker.emqx.io:8084/mqtt",
		"wss://broker.hivemq.com:8884/mqtt",
		"wss://iot.coreflux.cloud/mqtt",
	],
};

/** Two operators, so that one STUN outage does not hide the public address. */
export const stun: readonly string[] = [
	"stun:stun.cloudflare.com:3478",
	"stun:stun.l.google.com:19302",
];

const max = 8;
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const stunUrl = /^stuns?:(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;

/** `wss:`, or `ws:` on a loopback host for tests, without credentials, query or fragment. */
function relayUrl(text: string): boolean {
	if (!URL.canParse(text)) return false;
	const url = new URL(text);
	const scheme =
		url.protocol === "wss:" ||
		(url.protocol === "ws:" && loopback.has(url.hostname));
	return (
		scheme &&
		url.hostname !== "" &&
		url.username === "" &&
		url.password === "" &&
		url.search === "" &&
		url.hash === ""
	);
}

/**
 * Reads `KIND=URL` entries. No entries give the defaults; any entry replaces all defaults, so a test or a private
 * setup names every relay that sees a peer.
 */
export function parseRelays(entries: readonly string[]): Result<Relays> {
	if (entries.length === 0) return { ok: true, value: defaults };
	const lists: Record<Kind, string[]> = { tracker: [], nostr: [], mqtt: [] };
	const owner = new Map<string, Kind>();
	for (const entry of entries) {
		const mark = entry.indexOf("=");
		const kind = kinds.find((name) => name === entry.slice(0, mark));
		const url = entry.slice(mark + 1);
		if (kind === undefined)
			return {
				ok: false,
				error: `A relay entry must be ${kinds.join("=URL, ")}=URL: ${entry}`,
			};
		if (!relayUrl(url))
			return {
				ok: false,
				error: `Not a wss: relay URL (ws: only on a loopback host): ${url}`,
			};
		const other = owner.get(url);
		if (other !== undefined && other !== kind)
			return {
				ok: false,
				error: `One URL cannot be a ${other} relay and a ${kind} relay: ${url}`,
			};
		owner.set(url, kind);
		if (!lists[kind].includes(url)) lists[kind].push(url);
		if (lists[kind].length > max)
			return {
				ok: false,
				error: `At most ${max} ${kind} relays are allowed.`,
			};
	}
	return { ok: true, value: lists };
}

/** A comma- or space-separated STUN list; absent or empty gives the default, and `none` gives no STUN server. */
export function parseStun(
	value: string | undefined,
): Result<readonly string[]> {
	if (value?.trim().toLowerCase() === "none") return { ok: true, value: [] };
	const urls = (value ?? "").split(/[\s,]+/).filter((url) => url !== "");
	if (urls.length === 0) return { ok: true, value: stun };
	if (urls.length > max)
		return { ok: false, error: `At most ${max} STUN URLs are allowed.` };
	for (const url of urls) {
		if (/^turns?:/i.test(url))
			return { ok: false, error: "TURN URLs are not supported." };
		const match = stunUrl.exec(url);
		const port = match?.[1] === undefined ? undefined : Number(match[1]);
		if (match === null || (port !== undefined && (port < 1 || port > 65535)))
			return { ok: false, error: `Not a valid stun: or stuns: URL: ${url}` };
	}
	return { ok: true, value: urls };
}

/** No URLs give an empty server list, never an absent one: Trystero adds its own servers to an absent list. */
export function rtcConfig(urls: readonly string[]): RTCConfiguration {
	return { iceServers: urls.length === 0 ? [] : [{ urls: [...urls] }] };
}
