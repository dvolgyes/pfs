import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { chromium, firefox } from "@playwright/test";
import { kinds, RelayHub } from "../../dist/tests/relay-hub/hub.js";
import { build } from "./build.mjs";

/**
 * Spike S5 runner: serves the bundler-free site on loopback and joins two pages per case through the relay hub.
 * Usage: node spikes/s5/run.mjs   (after `npm run build` and `spikes/s0/prepare.sh`)
 */

const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
};

async function serve(root) {
	const server = createServer(async (request, response) => {
		const file = join(
			root,
			normalize(new URL(request.url, "http://x").pathname),
		);
		const body = file.startsWith(root)
			? await readFile(file).catch(() => null)
			: null;
		if (body === null) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { "content-type": types[extname(file)] }).end(body);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

const engines = { chromium, firefox };
const cases = [
	["strict", ["tracker"]],
	["strict", ["nostr"]],
	["strict", ["mqtt"]],
	["strict", kinds],
	["worker", ["mqtt"]],
	["native", ["mqtt"]],
	["native", kinds],
	["nohash", kinds],
];
const pairs = [
	["chromium", "chromium"],
	["firefox", "firefox"],
	["chromium", "firefox"],
];

const site = await build();
const { server, origin } = await serve(site);
const browsers = Object.fromEntries(
	await Promise.all(
		Object.entries(engines).map(async ([name, engine]) => [
			name,
			await engine.launch(),
		]),
	),
);

async function open(browser, url) {
	const context = await browser.newContext();
	const page = await context.newPage();
	const logs = [];
	page.on("console", (message) => {
		if (message.type() === "error") logs.push(message.text().slice(0, 160));
	});
	page.on("pageerror", (error) => logs.push(String(error).slice(0, 160)));
	await page.goto(url);
	return { context, page, logs };
}

async function run(pair, variant, wanted) {
	const hub = await RelayHub.start();
	const relays = Object.fromEntries(
		kinds.map((kind) => [kind, wanted.includes(kind) ? hub.urls(kind) : []]),
	);
	const room = randomBytes(16).toString("hex");
	const started = Date.now();
	const peers = await Promise.all(
		pair.map((name, index) =>
			open(
				browsers[name],
				`${origin}/${variant}.html#${new URLSearchParams({ label: `${name}-${index}`, room, relays: JSON.stringify(relays) })}`,
			),
		),
	);
	const met = await Promise.all(
		peers.map(({ page }) =>
			page
				.waitForFunction(
					() => window.state.joins > 0 && window.state.messages.length > 0,
					null,
					{ timeout: 15_000 },
				)
				.then(
					() => true,
					() => false,
				),
		),
	);
	const ms = Date.now() - started;
	const states = await Promise.all(
		peers.map(({ page }) =>
			page.evaluate(() => ({
				...window.state,
				inlineRan: window.inlineRan === true,
			})),
		),
	);
	await Promise.all(
		peers.map(({ page }) => page.evaluate(() => window.leave?.())),
	);
	await new Promise((resolve) => setTimeout(resolve, 500));
	const open_ = kinds
		.flatMap((kind) => hub.urls(kind))
		.reduce((sum, url) => sum + hub.stats(url).open, 0);
	const result = {
		pair: pair.join("+"),
		variant,
		relays: wanted.join(","),
		met,
		ms,
		loaded: states.map((s) => s.loaded === true),
		inlineRan: states.map((s) => s.inlineRan),
		violations: states.map((s) => [...new Set(s.violations)]),
		errors: states.map((s) => s.errors),
		failures: states.map((s) => s.failures.map((f) => f.slice(0, 160))),
		logs: peers.map((p) => [...new Set(p.logs)]),
		socketsAfterLeave: open_,
	};
	await Promise.all(peers.map(({ context }) => context.close()));
	await hub.close();
	return result;
}

for (const pair of pairs)
	for (const [variant, wanted] of cases)
		process.stdout.write(
			`${JSON.stringify(await run(pair, variant, wanted))}\n`,
		);

await Promise.all(Object.values(browsers).map((browser) => browser.close()));
server.close();
