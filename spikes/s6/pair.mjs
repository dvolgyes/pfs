import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseFlow } from "../s2/transfer.mjs";

/**
 * Spike S6 runner: direct pairs on loopback, one JSON line per run.
 * Usage: node spikes/s6/pair.mjs MIB RUNS SEND,RECV[/CHUNK[/HASH[/FLOW]]]...
 * For example: wn,wn  wrtc,ndc  wn,wn/262144/xxh3/high=4m,window=32m. HASH is chain, sha256 or xxh3.
 * Each run has a limit of S6_LIMIT_MS (default 300000); both sides are killed when it passes.
 */

const [mib, runs, ...pairs] = process.argv.slice(2);
const bytes = Number(mib) * 2 ** 20;
const script = fileURLToPath(new URL("./side.mjs", import.meta.url));
const limit = Number(process.env.S6_LIMIT_MS ?? 300_000);

function side(spec) {
	const child = fork(script, [JSON.stringify(spec)], {
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const result = new Promise((resolve) => {
		child.on("message", (m) => m.result && resolve(m.result));
		child.on("exit", (code, signal) =>
			resolve({ failed: code ?? signal, stderr: stderr.slice(0, 400) }),
		);
	});
	return { child, result };
}

for (const pair of pairs) {
	const [rtcs, chunk = "65536", hash = "", tune = ""] = pair.split("/");
	const [sendRtc, recvRtc = sendRtc] = rtcs.split(",");
	const flow = parseFlow(tune);
	for (let run = 1; run <= Number(runs); run += 1) {
		const spec = { bytes, chunk: Number(chunk), hash: hash || undefined, flow };
		const send = side({ ...spec, role: "send", rtc: sendRtc });
		const recv = side({ ...spec, role: "recv", rtc: recvRtc });
		send.child.on("message", (m) => m.sdp && recv.child.send(m));
		recv.child.on("message", (m) => m.sdp && send.child.send(m));
		const timer = setTimeout(() => {
			send.child.kill("SIGKILL");
			recv.child.kill("SIGKILL");
		}, limit);
		const [s, r] = await Promise.all([send.result, recv.result]);
		clearTimeout(timer);
		process.stdout.write(
			`${JSON.stringify({
				pair,
				mib: Number(mib),
				run,
				mibPerS: s.ms ? Math.round((Number(mib) / s.ms) * 1e4) / 10 : null,
				send: s,
				recv: r,
			})}\n`,
		);
	}
}
