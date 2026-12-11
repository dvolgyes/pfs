import { backends } from "../../src/cli/backend.ts";
import type { Role } from "../../src/core/protocol.ts";
import type { Relays } from "../../src/p2p/config.ts";
import { open } from "../../src/p2p/session.ts";

/**
 * One peer process for the exit test: it pairs, leaves, and then returns without `process.exit`, so any handle that
 * survives `leave()` keeps the process alive and the test sees it.
 */

const spec = JSON.parse(process.argv[2] ?? "{}") as {
	id: string;
	role: Role;
	relays: Relays;
};
let paired = () => {};
const ready = new Promise<void>((resolve) => {
	paired = resolve;
});
const session = await open({
	...spec,
	stun: [],
	polyfill: await backends["webrtc-node"](),
	handlers: {
		paired: () => paired(),
		lost: () => {},
		control: () => {},
		problem: (text) => process.stderr.write(`${text}\n`),
	},
});
await ready;
process.stdout.write("paired\n");
await session.leave();
process.stdout.write("left\n");
