import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox } from "@playwright/test";
import { kinds, RelayHub } from "../../dist/tests/relay-hub/hub.js";
import { build } from "../s5/build.mjs";
import { parseFlow } from "./transfer.mjs";

/**
 * Spike S1/S2 runner for pairs with a browser, on loopback. One JSON line per run.
 * Usage: node spikes/s2/browser.mjs MIB RUNS CASE...
 * A case is SENDER:RECEIVER:PATH:CHUNK_BYTES[:HASH[:FLOW]]; SENDER and RECEIVER are node, chromium or firefox.
 * HASH is digest (the chain), sha256 or xxh3, or empty; FLOW is for example high=4m,window=32m.
 */

const [mib, runs, ...cases] = process.argv.slice(2);
const bytes = Number(mib) * 1024 * 1024;
const limit = Number(process.env.S2_LIMIT_MS ?? 600_000);
const here = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".wasm": "application/wasm",
};

const site = await build();
await cp(here("./transfer.mjs"), `${site}app/transfer.mjs`);
await cp(here("./xxh3.wasm"), `${site}app/xxh3.wasm`);
await cp(here("./page.mjs"), `${site}app/page.mjs`);
const native = await readFile(`${site}native.html`, "utf8");
await writeFile(
	`${site}transfer.html`,
	native
		.replace(/<meta http-equiv[^>]*>\n/, "")
		.replace("app/main.mjs", "app/page.mjs"),
);

const server = createServer(async (request, response) => {
	const file = join(site, normalize(new URL(request.url, "http://x").pathname));
	const body = await readFile(file).catch(() => null);
	if (body === null) {
		response.writeHead(404).end();
		return;
	}
	response.writeHead(200, { "content-type": types[extname(file)] }).end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

function node(spec) {
	const child = spawn(
		process.execPath,
		[
			here("./peer.mjs"),
			JSON.stringify({ ...spec, rtc: process.env.S2_RTC ?? "werift" }),
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const timer = setTimeout(() => {
		child.kill("SIGTERM");
		setTimeout(() => child.kill("SIGKILL"), 3000).unref();
	}, limit);
	return {
		result: new Promise((resolve) =>
			child.on("exit", (code, signal) => {
				clearTimeout(timer);
				const last = stdout.trim().split("\n").at(-1);
				resolve(
					code === 0
						? JSON.parse(stdout)
						: {
								failed: code ?? signal,
								...(last ? JSON.parse(last) : {}),
								stderr: stderr.slice(0, 300),
							},
				);
			}),
		),
		close: async () => {},
	};
}

async function page(browser, spec) {
	const context = await browser.newContext();
	const tab = await context.newPage();
	const logs = [];
	tab.on("pageerror", (error) => logs.push(String(error).slice(0, 200)));
	await tab.goto(
		`${origin}/transfer.html#${encodeURIComponent(JSON.stringify(spec))}`,
	);
	return {
		result: tab
			.waitForFunction(() => window.result, null, { timeout: limit })
			.then(
				(handle) => handle.jsonValue(),
				(error) => ({ failed: String(error).slice(0, 120), logs }),
			),
		close: () => context.close(),
	};
}

const engines = { chromium, firefox };
const browsers = {};
async function peer(kind, spec) {
	if (kind === "node") return node(spec);
	browsers[kind] ??= await engines[kind].launch();
	return page(browsers[kind], spec);
}

for (const item of cases) {
	const [sender, receiver, path, chunk, digest = "", tune = ""] =
		item.split(":");
	for (let run = 1; run <= Number(runs); run += 1) {
		const hub = await RelayHub.start();
		const spec = {
			path,
			chunk: Number(chunk),
			hash: digest === "digest" ? "chain" : digest || undefined,
			flow: parseFlow(tune),
			bytes,
			room: randomBytes(16).toString("hex"),
			relays: Object.fromEntries(kinds.map((kind) => [kind, hub.urls(kind)])),
		};
		const recv = await peer(receiver, { ...spec, role: "recv" });
		const send = await peer(sender, { ...spec, role: "send" });
		const sent = await send.result;
		const got = await Promise.race([
			recv.result,
			new Promise((resolve) =>
				setTimeout(resolve, sent.failed === undefined ? limit : 3000, {
					failed: "no result",
				}),
			),
		]);
		await send.close();
		await recv.close();
		await hub.close();
		process.stdout.write(
			`${JSON.stringify({
				cell: item,
				mib: Number(mib),
				run,
				mibPerS: sent.ms
					? Math.round((bytes / 2 ** 20 / sent.ms) * 1e4) / 10
					: null,
				send: sent,
				recv: got,
			})}\n`,
		);
	}
}
for (const browser of Object.values(browsers)) await browser.close();
server.close();
