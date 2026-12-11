import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { kinds, RelayHub } from "../../dist/tests/relay-hub/hub.js";

/**
 * Spike S1/S2 runner: werift to werift on loopback, one JSON line per run.
 * Usage: node spikes/s2/run.mjs MIB RUNS CELL...
 * A cell is PATH:CHUNK_BYTES[:digest], for example inline:16000, bulk:1048576, own:65536, own:65536:digest.
 */

const [mib, runs, ...cells] = process.argv.slice(2);
const bytes = Number(mib) * 1024 * 1024;
const peerScript = fileURLToPath(new URL("./peer.mjs", import.meta.url));
const limit = Number(process.env.S2_LIMIT_MS ?? 600_000);

function peer(spec) {
	const child = spawn(process.execPath, [peerScript, JSON.stringify(spec)], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const timer = setTimeout(() => child.kill("SIGKILL"), limit);
	return new Promise((resolve) =>
		child.on("exit", (code) => {
			clearTimeout(timer);
			resolve(
				code === 0
					? JSON.parse(stdout)
					: { failed: code ?? "killed", stderr: stderr.slice(0, 300) },
			);
		}),
	);
}

for (const cell of cells) {
	const [path, chunk, digest] = cell.split(":");
	for (let run = 1; run <= Number(runs); run += 1) {
		const hub = await RelayHub.start();
		const spec = {
			path,
			chunk: Number(chunk),
			digest: digest === "digest",
			bytes,
			room: randomBytes(16).toString("hex"),
			relays: Object.fromEntries(kinds.map((kind) => [kind, hub.urls(kind)])),
		};
		const [sendRtc, recvRtc = sendRtc] = (process.env.S2_RTC ?? "werift").split(
			",",
		);
		const [send, recv] = await Promise.all([
			peer({ ...spec, role: "send", rtc: sendRtc }),
			peer({ ...spec, role: "recv", rtc: recvRtc }),
		]);
		await hub.close();
		process.stdout.write(
			`${JSON.stringify({
				cell,
				mib: Number(mib),
				run,
				mibPerS: send.ms
					? Math.round((bytes / 2 ** 20 / send.ms) * 1e4) / 10
					: null,
				send,
				recv,
			})}\n`,
		);
	}
}
