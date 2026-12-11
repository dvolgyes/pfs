import {
	createStrategy,
	type JoinRoom,
	type JoinRoomConfig,
	type StrategyAdapter,
} from "@trystero-p2p/core";
import { joinRoom as mqtt } from "../vendor/trystero/mqtt.mjs";
import { joinRoom as nostr } from "../vendor/trystero/nostr.mjs";
import { joinRoom as tracker } from "../vendor/trystero/torrent.mjs";
import { type Kind, kinds, type Relays } from "./config.ts";

export type Config = JoinRoomConfig & { readonly relays: Relays };

const adapters: Readonly<Record<Kind, StrategyAdapter<object>>> = {
	tracker,
	nostr,
	mqtt,
};

/**
 * One Trystero strategy over trackers, Nostr relays and MQTT brokers (ADR 0001).
 * `init` returns the adapters' leased promises unchanged, because Trystero releases a lease by that exact promise
 * and reads the boot-failure marker from it; a side table from relay client to adapter routes the other calls.
 */
export function strategy(): JoinRoom<Config> {
	const owners = new WeakMap<object, StrategyAdapter<object>>();
	const owner = (client: object): StrategyAdapter<object> => {
		const adapter = owners.get(client);
		if (adapter === undefined)
			throw new Error("relay client without a known adapter");
		return adapter;
	};
	return createStrategy<object, Config>({
		defaultConfig: { trickleIce: false },
		init: (config) =>
			kinds.flatMap((kind) => {
				const urls = config.relays[kind];
				if (urls.length === 0) return [];
				const adapter = adapters[kind];
				const leases = [
					adapter.init({
						...config,
						relayConfig: { ...config.relayConfig, urls: [...urls] },
					}),
				].flat();
				for (const lease of leases)
					Promise.resolve(lease).then(
						(client) => owners.set(client, adapter),
						() => {},
					);
				return leases;
			}),
		subscribe: (client, ...rest) => owner(client).subscribe(client, ...rest),
		announce: (client, ...rest) => owner(client).announce(client, ...rest),
	});
}
