import { createStrategy } from "@trystero-p2p/core";
import { joinRoom as mqtt } from "./adapters/mqtt.mjs";
import { joinRoom as nostr } from "./adapters/nostr.mjs";
import { joinRoom as tracker } from "./adapters/torrent.mjs";

/**
 * Spike S0: one Trystero strategy over trackers, Nostr relays and MQTT brokers. `init` returns the leased promises
 * of the adapters unchanged, because Trystero releases a lease by that exact promise and reads the boot-failure
 * marker from it. A side table from relay client to adapter routes `subscribe` and `announce`.
 * Negative control: with S0_WRAP set, `init` returns `.then()` copies of the leases, as the 0.26 composite did.
 */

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
			return process.env.S0_WRAP ? leases.map((l) => l.then((c) => c)) : leases;
		}),
	subscribe: (client, ...rest) => owners.get(client).subscribe(client, ...rest),
	announce: (client, ...rest) => owners.get(client).announce(client, ...rest),
});
