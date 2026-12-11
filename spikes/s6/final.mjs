import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";

/**
 * Spike S6 final benchmark: runs each section in turn, only on an idle machine.
 * Usage: node spikes/s6/final.mjs OUT_DIR [SECTION...]
 * Before each section it waits until the 1-minute load average is below FINAL_LOAD (default 1.5), for at most
 * FINAL_WAIT_S seconds (default 1800); a section that cannot start is recorded as skipped.
 * OUT_DIR/meta.jsonl records the load and the busiest processes before and after each section.
 */

const [out, ...only] = process.argv.slice(2);
if (!out)
	throw new Error("usage: node spikes/s6/final.mjs OUT_DIR [SECTION...]");
const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = process.env.FINAL_HASHBENCH;
const limit = Number(process.env.FINAL_LOAD ?? 1.5);
const waitS = Number(process.env.FINAL_WAIT_S ?? 1800);
mkdirSync(out, { recursive: true });
const meta = createWriteStream(`${out}/meta.jsonl`, { flags: "a" });

const base = "65536";
const tuned = ["262144", "high=4m,low=1m,window=32m,ackEvery=4m"];
const sweep = [];
for (const chunk of ["65536", "262144"])
	for (const [high, low] of [
		["1m", "256k"],
		["4m", "1m"],
	])
		for (const [window, ackEvery] of [
			["8m", "1m"],
			["32m", "4m"],
		])
			sweep.push(
				`wn,wn/${chunk}//high=${high},low=${low},window=${window},ackEvery=${ackEvery}`,
			);
sweep.push("wn,wn/262144//high=4m,low=1m,window=64m,ackEvery=8m");
const directions = [
	"node:chromium",
	"chromium:node",
	"node:firefox",
	"firefox:node",
];

const sections = {
	hashNode: { cmd: ["node", `${scratch}/node.mjs`], needs: scratch },
	hashBrowser: { cmd: ["node", `${scratch}/browser.mjs`], needs: scratch },
	backends: {
		cmd: [
			"node",
			"spikes/s6/pair.mjs",
			"256",
			"3",
			"wn,wn",
			"wrtc,wrtc",
			"werift,werift",
		],
	},
	sweep: { cmd: ["node", "spikes/s6/pair.mjs", "256", "3", ...sweep] },
	hashDirect: {
		cmd: [
			"node",
			"spikes/s6/pair.mjs",
			"256",
			"3",
			...["", "xxh3", "sha256", "chain"].flatMap((hash) => [
				`wn,wn/${base}/${hash}`,
				`wn,wn/${tuned[0]}/${hash}/${tuned[1]}`,
			]),
		],
	},
	browsers: {
		cmd: [
			"node",
			"spikes/s2/browser.mjs",
			"256",
			"3",
			...directions.flatMap((d) => [
				`${d}:own:${base}`,
				`${d}:own:${tuned[0]}::${tuned[1]}`,
				`${d}:own:${tuned[0]}:xxh3:${tuned[1]}`,
				`${d}:own:${tuned[0]}:sha256:${tuned[1]}`,
			]),
		],
		env: { S2_RTC: "wn", S2_LIMIT_MS: "240000" },
	},
	wrtcBrowsers: {
		cmd: [
			"node",
			"spikes/s2/browser.mjs",
			"256",
			"3",
			...directions.map((d) => `${d}:own:${base}`),
		],
		env: { S2_RTC: "wrtc", S2_LIMIT_MS: "240000" },
	},
	firefoxLoaded: {
		cmd: [
			"node",
			"spikes/s2/browser.mjs",
			"256",
			"10",
			`node:firefox:own:${tuned[0]}::${tuned[1]}`,
		],
		env: { S2_RTC: "wn", S2_LIMIT_MS: "240000" },
		load: ["node", "spikes/s2/run.mjs", "2048", "2", "own:65536"],
	},
};

const busiest = () =>
	execFileSync("ps", ["-eo", "pcpu,comm", "--sort=-pcpu"], { encoding: "utf8" })
		.split("\n")
		.slice(1, 6)
		.map((line) => line.trim());

async function idle() {
	const until = Date.now() + waitS * 1000;
	while (loadavg()[0] >= limit) {
		if (Date.now() > until) return false;
		await new Promise((r) => setTimeout(r, 15_000));
	}
	return true;
}

function run(cmd, env, file) {
	const child = spawn(cmd[0], cmd.slice(1), {
		cwd: root,
		env: { ...process.env, ...env },
	});
	const sink = createWriteStream(file, { flags: "a" });
	child.stdout.pipe(sink);
	child.stderr.pipe(sink);
	return new Promise((resolve) => child.on("exit", resolve));
}

for (const [name, section] of Object.entries(sections)) {
	if (only.length && !only.includes(name)) continue;
	if ("needs" in section && !section.needs) {
		meta.write(
			`${JSON.stringify({ name, skipped: "FINAL_HASHBENCH is not set" })}\n`,
		);
		continue;
	}
	if (process.env.FINAL_DRY) {
		process.stdout.write(`${name}: ${JSON.stringify(section)}\n`);
		continue;
	}
	const ready = await idle();
	const before = {
		load: loadavg(),
		busiest: busiest(),
		at: new Date().toISOString(),
	};
	if (!ready) {
		meta.write(
			`${JSON.stringify({ name, skipped: "machine not idle", before })}\n`,
		);
		continue;
	}
	process.stderr.write(`${before.at} ${name}\n`);
	const load = section.load
		? spawn(section.load[0], section.load.slice(1), {
				cwd: root,
				stdio: "ignore",
				detached: true,
			})
		: null;
	const code = await run(section.cmd, section.env, `${out}/${name}.jsonl`);
	if (load) process.kill(-load.pid, "SIGTERM");
	const after = {
		load: loadavg(),
		busiest: busiest(),
		at: new Date().toISOString(),
	};
	meta.write(`${JSON.stringify({ name, code, before, after })}\n`);
}
meta.end();
