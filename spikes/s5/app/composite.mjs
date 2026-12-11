import { createStrategy } from "@trystero-p2p/core";
import { joinRoom as mqtt } from "./adapters/mqtt.mjs";
import { joinRoom as nostr } from "./adapters/nostr.mjs";
import { joinRoom as tracker } from "./adapters/torrent.mjs";

/** Spike S5: the composite of spike S0 for the browser. */

const adapters = { tracker, nostr, mqtt };
const owners = new WeakMap();

export const joinRoom = createStrategy({
	defaultConfig: { trickleIce: false },
	init: (config) =>
		Object.entries(adapters).flatMap(([kind, adapter]) => {
			const urls = config.relays[kind] ?? [];
			if (urls.length === 0) return [];
			const leases = [
				adapter.init({
					...config,
					relayConfig: { ...config.relayConfig, urls },
				}),
			].flat();
			for (const lease of leases)
				lease.then(
					(client) => owners.set(client, adapter),
					() => {},
				);
			return leases;
		}),
	subscribe: (client, ...rest) => owners.get(client).subscribe(client, ...rest),
	announce: (client, ...rest) => owners.get(client).announce(client, ...rest),
});
