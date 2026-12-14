import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { size } from "../../src/cli/term.ts";
import { RelayHub } from "../../src/testing/hub.ts";

const main = fileURLToPath(new URL("../../src/cli/main.js", import.meta.url));
const wait = 60_000;
const mib = 1024 * 1024;
const limit = 180_000;

/** A running CLI process, its output so far, and its exit code. */
interface Run {
	readonly child: ChildProcess;
	readonly out: string[];
	readonly err: string[];
	readonly exit: Promise<number | null>;
	/** The highest peak RSS that /proc reported, in bytes; 0 where /proc is missing. */
	readonly peak: () => number;
}

function cli(t: TestContext, args: readonly string[], input?: string): Run {
	const child = spawn(process.execPath, [main, ...args], {
		stdio: ["pipe", "pipe", "pipe"],
	});
	t.after(() => {
		if (child.exitCode === null) child.kill("SIGKILL");
	});
	const out: string[] = [];
	const err: string[] = [];
	child.stdout?.setEncoding("utf8").on("data", (text: string) => {
		out.push(...text.split("\n").filter(Boolean));
	});
	child.stderr?.setEncoding("utf8").on("data", (text: string) => {
		err.push(text);
	});
	if (input === undefined) child.stdin?.end();
	else child.stdin?.end(input);
	let peak = 0;
	const status = `/proc/${child.pid}/status`;
	const poll = setInterval(() => {
		readFile(status, "utf8").then(
			(text) => {
				const kib = Number(/VmHWM:\s+(\d+)/.exec(text)?.[1] ?? 0);
				peak = Math.max(peak, kib * 1024);
			},
			() => {},
		);
	}, 100);
	const exit = once(child, "exit").then(([code]) => {
		clearInterval(poll);
		return code as number | null;
	});
	return { child, out, err, exit, peak: () => peak };
}

async function until(check: () => boolean, ms = wait): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		assert.ok(Date.now() < deadline, `no change in ${ms} ms`);
		await sleep(20);
	}
}

async function setup(t: TestContext) {
	const hub = await RelayHub.start();
	t.after(() => hub.close());
	const dir = await mkdtemp(join(tmpdir(), "peer-file-send-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const net = [
		...hub.urls("nostr").flatMap((url) => ["--relay", `nostr=${url}`]),
		"--stun",
		"none",
	];
	return { hub, dir, net };
}

async function sha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const part of createReadStream(path)) hash.update(part);
	return hash.digest("hex");
}

/** Writes `bytes` random bytes in 1 MiB parts, so the test itself stays small in memory. */
async function random(path: string, bytes: number): Promise<void> {
	const parts: Buffer[] = [];
	for (let done = 0; done < bytes; done += mib)
		parts.push(randomBytes(Math.min(mib, bytes - done)));
	await writeFile(path, parts);
}

/** Starts a sender and returns it with the code it printed. */
async function sender(t: TestContext, args: readonly string[]) {
	const run = cli(t, ["send", ...args]);
	await until(() => run.out.length >= 2 || run.child.exitCode !== null, wait);
	assert.equal(run.out.length, 2, run.err.join(""));
	return { run, code: run.out[0] ?? "" };
}

test("256 MiB arrive with equal bytes, a verified hash and bounded memory", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "big.bin");
	await random(file, 256 * mib);
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [file, ...net]);
	const receive = cli(t, [
		"receive",
		send.code,
		"-o",
		out,
		"--yes",
		"--max-bytes",
		String(256 * mib),
		...net,
	]);
	assert.equal(await receive.exit, 0, receive.err.join(""));
	assert.equal(await send.run.exit, 0, send.run.err.join(""));
	assert.deepEqual(receive.out, [join(out, "big.bin")]);
	assert.equal(await sha256(join(out, "big.bin")), await sha256(file));
	assert.deepEqual(await readdir(out), ["big.bin"]);
	assert.match(receive.err.join(""), /^Received\. Hash verified\.$/m);
	assert.match(
		send.run.err.join(""),
		/^Sent\. Hash verified by the receiver\.$/m,
	);
	assert.equal(send.run.out.length, 2);
	const cap = 200 * mib;
	for (const [side, run] of [
		["sender", send.run],
		["receiver", receive],
	] as const) {
		t.diagnostic(`${side} peak RSS ${size(run.peak())}`);
		if (process.platform === "linux")
			assert.ok(run.peak() > 0, `${side}: /proc gave no peak RSS`);
		assert.ok(run.peak() < cap, `${side} peak RSS ${run.peak()} B`);
	}
});

test("send prints a link to the page on GitHub Pages", {
	timeout: 20_000,
}, async (t) => {
	const { dir, net } = await setup(t);
	const plain = join(dir, "a.txt");
	await writeFile(plain, "x");
	const send = await sender(t, [plain, ...net]);
	assert.match(
		send.run.out[1] ?? "",
		/^https:\/\/dvolgyes\.github\.io\/pfs\/#/,
	);
});

test("license prints the project and every dependency licence to stdout", {
	timeout: 20_000,
}, async (t) => {
	const run = cli(t, ["license"]);
	assert.equal(await run.exit, 0);
	assert.deepEqual(run.err, []);
	const lines = run.out;
	assert.match(lines[0] ?? "", /^peer-file-send \d+\.\d+\.\d+, MIT$/);
	assert.equal(lines[1], "Copyright (c) 2026 David Völgyes");
	const webrtc = lines.findIndex((line) =>
		/^@webrtc-node\/webrtc \S+, MPL-2\.0, command line$/.test(line),
	);
	assert.ok(webrtc > 0, lines.join("\n"));
	assert.match(lines[webrtc + 1] ?? "", /^ {2}\S+ \S+, \S+/);
	assert.ok(
		lines.some((line) => /^barcode-detector \S+, MIT, page$/.test(line)),
	);
	assert.ok(lines.includes("DM Sans fonts, OFL-1.1, page"));
});

test("license takes no arguments", { timeout: 20_000 }, async (t) => {
	const run = cli(t, ["license", "extra"]);
	assert.equal(await run.exit, 2);
	assert.match(run.err.join(""), /peer-file-send license\n/);
	assert.deepEqual(run.out, []);
});

test("send has no --digest option", { timeout: 20_000 }, async (t) => {
	const { dir } = await setup(t);
	const plain = join(dir, "a.txt");
	await writeFile(plain, "x");
	const run = cli(t, ["send", plain, "--digest"]);
	assert.equal(await run.exit, 2);
	assert.match(run.err.join(""), /--digest/);
	assert.deepEqual(run.out, []);
});

test("send takes --bits 64 or 128, not 96", { timeout: 20_000 }, async (t) => {
	const { dir } = await setup(t);
	const plain = join(dir, "a.txt");
	await writeFile(plain, "x");
	const run = cli(t, ["send", plain, "--bits", "96"]);
	assert.equal(await run.exit, 2);
	assert.match(run.err.join(""), /--bits must be one of: 64, 128\./);
	assert.match(run.err.join(""), /--bits 64\|128 /);
	assert.deepEqual(run.out, []);
});

test("a killed sender leaves no final file, and an interrupted receiver deletes its part file", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "big.bin");
	await random(file, 256 * mib);
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [file, ...net]);
	const receive = cli(t, [
		"receive",
		send.code,
		"-o",
		out,
		"--yes",
		"--max-bytes",
		String(256 * mib),
		...net,
	]);
	await until(() => receive.err.join("").includes("Receiving."));
	await sleep(300);
	send.run.child.kill("SIGKILL");
	await until(() => receive.err.join("").includes("connection was lost"));
	assert.deepEqual(await readdir(out), ["big.bin.part"]);
	receive.child.kill("SIGINT");
	assert.equal(await receive.exit, 130);
	assert.deepEqual(await readdir(out), []);
});

test("--yes needs --max-bytes", { timeout: 20_000 }, async (t) => {
	const run = cli(t, ["receive", "0000-0000-0000-0000", "--yes"]);
	assert.equal(await run.exit, 2);
	assert.match(run.err.join(""), /--yes needs --max-bytes/);
});

test("an offer over --max-bytes is refused without a prompt, and nothing is stored", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "a.txt");
	await writeFile(file, "x".repeat(1000));
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [file, ...net]);
	const receive = cli(
		t,
		["receive", send.code, "-o", out, "--max-bytes", "999", ...net],
		"y\n",
	);
	assert.equal(await receive.exit, 1);
	assert.equal(await send.run.exit, 1);
	assert.match(send.run.err.join(""), /refused/);
	assert.doesNotMatch(receive.err.join(""), /\[y\/N\]/);
	assert.deepEqual(await readdir(out), []);
});

test("the prompt shows the offer and a no refuses it", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "a.txt");
	await writeFile(file, "hello");
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [file, ...net, "--message", "Ann: the notes"]);
	const receive = cli(t, ["receive", send.code, "-o", out, ...net], "n\n");
	assert.equal(await receive.exit, 1);
	assert.equal(await send.run.exit, 1);
	assert.match(
		receive.err.join(""),
		/"a\.txt", 5 B, with the message "Ann: the notes" \(not verified\)\? \[y\/N\]/,
	);
	assert.deepEqual(await readdir(out), []);
});

test("the sender refuses a name outside the name rule and control characters in --message", {
	timeout: 20_000,
}, async (t) => {
	const { dir } = await setup(t);
	const hidden = join(dir, ".hidden");
	await writeFile(hidden, "x");
	const dotted = cli(t, ["send", hidden]);
	assert.equal(await dotted.exit, 2);
	assert.match(dotted.err.join(""), /name/i);
	const plain = join(dir, "a.txt");
	await writeFile(plain, "x");
	const escaped = cli(t, ["send", plain, "--message", "Ann\u001b[2J"]);
	assert.equal(await escaped.exit, 2);
	assert.match(escaped.err.join(""), /--message/);
	assert.deepEqual(dotted.out, []);
	assert.deepEqual(escaped.out, []);
});

test("a phrase works as the code and the receiver shows the words it read", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "a.txt");
	await writeFile(file, "hello");
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [file, ...net, "--words", "5"]);
	const words = send.code.split(" ");
	assert.equal(words.length, 5);
	const typed = words.join("-").toUpperCase();
	const receive = cli(t, [
		"receive",
		typed,
		"-o",
		out,
		"--yes",
		"--max-bytes",
		"5",
		...net,
	]);
	assert.equal(await receive.exit, 0, receive.err.join(""));
	assert.equal(await send.run.exit, 0);
	assert.ok(receive.err.join("").includes(send.code), receive.err.join(""));
	assert.equal(await readFile(join(out, "a.txt"), "utf8"), "hello");
});

test("--debug writes the connection path to stderr, and without it the CLI writes none", {
	timeout: limit,
}, async (t) => {
	const { dir, net } = await setup(t);
	const file = join(dir, "a.txt");
	await writeFile(file, "hello");
	const out = join(dir, "out");
	await mkdir(out);
	const send = await sender(t, [
		file,
		...net,
		"--debug",
		"--backend",
		"werift",
	]);
	const receive = cli(t, [
		"receive",
		send.code,
		"-o",
		out,
		"--yes",
		"--max-bytes",
		"5",
		...net,
	]);
	assert.equal(await receive.exit, 0, receive.err.join(""));
	assert.equal(await send.run.exit, 0, send.run.err.join(""));
	const said = send.run.err.join("");
	assert.match(said, /Connection: Connected directly on a private network/);
	assert.match(said, /This device: local address/);
	assert.doesNotMatch(said, /\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}:[0-9a-f]{1,4}:/);
	assert.doesNotMatch(receive.err.join(""), /Connection:/);
	assert.equal(send.run.out.length, 2);
});
