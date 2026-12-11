import type { BrowserContext } from "@playwright/test";
import { WebSocket } from "ws";
import { defaults, kinds } from "../../src/p2p/config.ts";
import type { RelayHub } from "../relay-hub/hub.ts";

/**
 * Routes the page's sockets to the default relays into the local hub: the default relay `i` of each kind becomes
 * the hub relay `i` of that kind, so the page runs with its own relay list and CSP, and no socket leaves the machine.
 * The hub needs as many relays of each kind as the longest default list.
 */
export async function bridge(context: BrowserContext, hub: RelayHub) {
	const routes = new Map<string, string>();
	for (const kind of kinds)
		defaults[kind].forEach((url, index) => {
			const target = hub.urls(kind)[index];
			if (target === undefined)
				throw new Error(`The hub has no ${kind} relay ${index}.`);
			routes.set(new URL(url).href, target);
		});
	await context.routeWebSocket(
		(url) => routes.has(url.href),
		(route) => {
			const target = routes.get(new URL(route.url()).href) ?? "";
			const socket = new WebSocket(target);
			const waiting: (string | Buffer)[] = [];
			socket.on("open", () => {
				for (const message of waiting.splice(0)) socket.send(message);
			});
			socket.on("message", (data, binary) =>
				route.send(binary ? Buffer.from(data as Buffer) : String(data)),
			);
			socket.on("close", () => route.close());
			socket.on("error", () => route.close());
			route.onMessage((message) => {
				if (socket.readyState === WebSocket.OPEN) socket.send(message);
				else waiting.push(message);
			});
			route.onClose(() => socket.close());
		},
	);
}

/** The `--relay` arguments that point the CLI at the same hub relays. */
export function relayArgs(hub: RelayHub): string[] {
	return kinds.flatMap((kind) =>
		defaults[kind].flatMap((_, index) => [
			"--relay",
			`${kind}=${hub.urls(kind)[index]}`,
		]),
	);
}
