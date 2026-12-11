import { monitorEventLoopDelay } from "node:perf_hooks";
import { ownReceiver, ownSender } from "../s2/transfer.mjs";
import { load } from "./backends.mjs";

/**
 * Spike S6: one side of a direct pair without Trystero. The parent relays one offer and one answer over IPC
 * (complete SDP, no trickle). The side runs the S2 transfer on the negotiated channel and sends its result.
 */

const spec = JSON.parse(process.argv[2]);
const RTC = await load(spec.rtc);
const lag = monitorEventLoopDelay({ resolution: 20 });
lag.enable();
const pc = new RTC({ iceServers: [] });
const message = () =>
	new Promise((resolve) => process.once("message", resolve));

async function gathered() {
	for (let i = 0; i < 100 && pc.iceGatheringState !== "complete"; i += 1)
		await new Promise((r) => setTimeout(r, 50));
	const { type, sdp } = pc.localDescription;
	return { type, sdp };
}

let run;
if (spec.role === "send") {
	run = ownSender(pc, spec);
	await pc.setLocalDescription(await pc.createOffer());
	process.send(await gathered());
	await pc.setRemoteDescription(await message());
} else {
	await pc.setRemoteDescription(await message());
	run = ownReceiver(pc, spec);
	await pc.setLocalDescription(await pc.createAnswer());
	process.send(await gathered());
}
const result = await run;
if (spec.role === "send") pc.close();
else
	await new Promise((resolve) => {
		const timer = setTimeout(resolve, 10_000);
		pc.addEventListener("connectionstatechange", () => {
			if (pc.connectionState === "closed") {
				clearTimeout(timer);
				resolve();
			}
		});
	});
pc.close();
process.send({
	result: {
		rtc: spec.rtc,
		...result,
		events: undefined,
		peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
		cpuMs: Math.round(
			(process.cpuUsage().user + process.cpuUsage().system) / 1000,
		),
		loop: {
			maxMs: Math.round(lag.max / 1e6),
			p99Ms: Math.round(lag.percentile(99) / 1e6),
		},
	},
});
setTimeout(() => process.exit(0), 100);
