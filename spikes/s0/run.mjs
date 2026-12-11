import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { kinds, RelayHub } from "../../dist/tests/relay-hub/hub.js";

/**
 * Spike S0 runner: starts the local relay hub and pairs of peer processes, and prints one JSON line per trial.
 * Usage: node spikes/s0/run.mjs [TRIALS]   (after `npm run build` and `spikes/s0/prepare.sh`)
 */

const trials = Number(process.argv[2] ?? 3);
const peerScript = fileURLToPath(new URL("./peer.mjs", import.meta.url));
const exitLimit = 5000;
const base = { wait: 20_000, hold: 4000, stay: 3000, linger: 1500 };

function peer(spec) {
	const child = spawn(process.execPath, [peerScript, JSON.stringify(spec)], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	const events = [];
	const waiting = new Map();
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	createInterface({ input: child.stdout }).on("line", (line) => {
		const event = JSON.parse(line);
		events.push(event);
		waiting.get(event.event)?.resolve(event);
	});
	const exited = new Promise((resolve) => child.on("exit", resolve));
	const seen = (name) => {
		const found = events.find((event) => event.event === name);
		if (found) return Promise.resolve(found);
		if (!waiting.has(name)) waiting.set(name, Promise.withResolvers());
		return Promise.race([waiting.get(name).promise, exited.then(() => null)]);
	};
	const finish = async () => {
		const done = await seen("done");
		const doneAt = Date.now();
		const code = await Promise.race([
			exited,
			sleep(exitLimit, "hung", { ref: false }),
		]);
		if (code === "hung") child.kill("SIGKILL");
		return {
			exit: code,
			exitMs: Date.now() - doneAt,
			handles: done?.handles,
			stderr: stderr.trim().split("\n").slice(0, 6).join(" | "),
		};
	};
	return { events, seen, finish };
}

const openSockets = (hub) =>
	kinds
		.flatMap((kind) => hub.urls(kind))
		.reduce((sum, url) => sum + hub.stats(url).open, 0);

const pick = (hub, wanted) =>
	Object.fromEntries(
		kinds.map((kind) => [kind, wanted.includes(kind) ? hub.urls(kind) : []]),
	);

async function pair(name, wanted) {
	const hub = await RelayHub.start();
	const room = randomBytes(16).toString("hex");
	const relays = pick(hub, wanted);
	const peers = ["a", "b"].map((label) =>
		peer({ ...base, label, room, relays }),
	);
	const steady = await Promise.all(peers.map((p) => p.seen("steady")));
	const peakOpen = openSockets(hub);
	await Promise.all(peers.map((p) => p.seen("left")));
	await sleep(500);
	const openAfterLeave = openSockets(hub);
	const ends = await Promise.all(peers.map((p) => p.finish()));
	await hub.close();
	return {
		scenario: name,
		joinMs: peers.map(
			(p) => p.events.find((e) => e.event === "join")?.ms ?? null,
		),
		iceServers: peers.map(
			(p) => p.events.find((e) => e.event === "join")?.iceServers,
		),
		steady: steady.map(
			(s) =>
				s && {
					outcome: s.outcome,
					joins: s.joins,
					leaves: s.leaves,
					messages: s.messages,
					peers: s.peers,
					made: s.made,
					connected: s.connected,
				},
		),
		errors: peers.flatMap((p) =>
			p.events.filter((e) => e.event === "error").map((e) => e.code),
		),
		peakOpen,
		openAfterLeave,
		ends,
	};
}

async function unreachable() {
	const hub = await RelayHub.start();
	const relays = pick(hub, kinds);
	await hub.close();
	const lone = peer({
		...base,
		wait: 30_000,
		label: "a",
		room: randomBytes(16).toString("hex"),
		relays,
	});
	const steady = await lone.seen("steady");
	const end = await lone.finish();
	return {
		scenario: "unreachable",
		outcome: steady?.outcome,
		ms: steady?.ms,
		errors: lone.events.filter((e) => e.event === "error"),
		end,
	};
}

async function third() {
	const hub = await RelayHub.start();
	const room = randomBytes(16).toString("hex");
	const spec = { ...base, room, relays: pick(hub, kinds), maxUsers: 2 };
	const first = ["a", "b"].map((label) =>
		peer({ ...spec, label, stay: 12_000 }),
	);
	await Promise.all(first.map((p) => p.seen("steady")));
	const late = peer({ ...spec, label: "c", wait: 8000, stay: 0 });
	const lateSteady = await late.seen("steady");
	const ends = await Promise.all([...first, late].map((p) => p.finish()));
	await hub.close();
	return {
		scenario: "maxUsers=2, third peer",
		firstSteady: first.map((p) => {
			const s = p.events.find((e) => e.event === "steady");
			return (
				s && { outcome: s.outcome, joins: s.joins, connected: s.connected }
			);
		}),
		firstJoins: first.map(
			(p) => p.events.filter((e) => e.event === "join").length,
		),
		late: lateSteady && {
			outcome: lateSteady.outcome,
			joins: lateSteady.joins,
			made: lateSteady.made,
			connected: lateSteady.connected,
		},
		lateErrors: late.events
			.filter((e) => e.event === "error")
			.map((e) => `${e.code}: ${e.message}`),
		firstErrors: first.flatMap((p) =>
			p.events.filter((e) => e.event === "error").map((e) => e.code),
		),
		exits: ends.map((end) => end.exit),
	};
}

const scenarios = [
	...kinds.map((kind) => [`${kind} only`, () => pair(`${kind} only`, [kind])]),
	["all three", () => pair("all three", kinds)],
	["unreachable", unreachable],
	["third", third],
];

for (const [, run] of scenarios)
	for (let trial = 1; trial <= trials; trial += 1)
		process.stdout.write(`${JSON.stringify({ trial, ...(await run()) })}\n`);
