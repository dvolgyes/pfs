import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox } from "@playwright/test";

/**
 * Spike S4 runner: one browser per case, one JSON line per case.
 * Usage: node spikes/s4/run.mjs OUT_DIR CASE_JSON...
 * A case is {engine, mode, bytes, csp?, trigger?, pingMs?, abortAt?, stallAt?, stallMs?, removeAfterMs?, download?}.
 * `peakMiB` is the largest sum of the proportional set sizes of all processes below this one.
 */

const [out, ...cases] = process.argv.slice(2);
const site = fileURLToPath(new URL("./site/", import.meta.url));
const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
};
const strict = "default-src 'none'; script-src 'self'";

const server = createServer(async (request, response) => {
	const url = new URL(request.url, "http://x");
	if (url.pathname === "/") {
		const csp = url.searchParams.get("csp");
		const meta = csp
			? `<meta http-equiv="Content-Security-Policy" content="${csp}">`
			: "";
		response
			.writeHead(200, { "content-type": types[".html"] })
			.end(
				`<!doctype html><meta charset="utf-8">${meta}<title>s4</title><link rel="icon" href="data:,"><script type="module" src="./page.mjs"></script>`,
			);
		return;
	}
	const file = join(site, normalize(url.pathname));
	const body = await readFile(file).catch(() => null);
	if (body === null) {
		response.writeHead(404).end();
		return;
	}
	response.writeHead(200, { "content-type": types[extname(file)] }).end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

function below(root) {
	const rows = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" })
		.trim()
		.split("\n")
		.map((row) => row.trim().split(/\s+/).map(Number));
	const found = [];
	let layer = [root];
	while (layer.length > 0) {
		layer = rows
			.filter(([, parent]) => layer.includes(parent))
			.map(([pid]) => pid);
		found.push(...layer);
	}
	return found;
}

const kib = (text, field) =>
	Number(new RegExp(`^${field}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);

function kind(cmdline) {
	const args = cmdline.split("\0");
	const type = args.find((arg) => arg.startsWith("--type="));
	if (type) return type.slice(7);
	const at = args.indexOf("-contentproc");
	if (at >= 0) return `content:${args.at(-1)}`;
	return args[0].split("/").at(-1);
}

/** Sums the proportional set size of every process below this one, and keeps the per-process split. */
async function pss() {
	let total = 0;
	const parts = [];
	for (const pid of below(process.pid)) {
		const text = await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(
			() => "",
		);
		const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(
			() => "",
		);
		const all = kib(text, "Pss");
		total += all;
		if (all > 20 * 1024)
			parts.push({
				pid,
				kind: kind(cmdline),
				mib: Math.round(all / 1024),
				anon: Math.round(kib(text, "Pss_Anon") / 1024),
				shmem: Math.round(kib(text, "Pss_Shmem") / 1024),
			});
	}
	return { mib: Math.round(total / 1024), parts };
}

const engines = { chromium, firefox };
for (const text of cases) {
	const spec = { name: "s4.bin", download: true, ...JSON.parse(text) };
	const downloads = join(out, "downloads");
	await rm(downloads, { recursive: true, force: true });
	await mkdir(downloads, { recursive: true });
	const browser = await engines[spec.engine].launch({
		downloadsPath: downloads,
	});
	const context = await browser.newContext();
	const page = await context.newPage();
	const logs = [];
	page.on("pageerror", (error) => logs.push(String(error).slice(0, 200)));
	const base = await pss();
	const baseMiB = base.mib;
	let peakMiB = baseMiB;
	let peak = base;
	const started = Date.now();
	const curve = [];
	const sampler = setInterval(async () => {
		const now = await pss();
		if (now.mib > peakMiB) {
			peakMiB = now.mib;
			peak = { ...now, atMs: Date.now() - started };
		}
		if (curve.length === 0 || Date.now() - started >= curve.length * 5000)
			curve.push(now.mib);
	}, 250);
	const limit = Number(process.env.S4_LIMIT_MS ?? 600_000);
	const saved = spec.download
		? page.waitForEvent("download", { timeout: limit }).then(
				async (download) => {
					const failure = await download.failure();
					const path = failure ? null : await download.path();
					return {
						failure,
						bytes: path ? (await stat(path)).size : null,
						name: download.suggestedFilename(),
					};
				},
				(error) => ({ missing: String(error).slice(0, 80) }),
			)
		: Promise.resolve(null);
	const csp =
		spec.csp === undefined
			? ""
			: `?csp=${encodeURIComponent(spec.csp === "strict" ? strict : spec.csp)}`;
	await page.goto(
		`${origin}/${csp}#${encodeURIComponent(JSON.stringify(spec))}`,
	);
	const result = await page
		.waitForFunction(() => window.result, null, { timeout: limit })
		.then(
			(handle) => handle.jsonValue(),
			(error) => ({ failed: String(error).slice(0, 120) }),
		);
	const download = await saved;
	clearInterval(sampler);
	process.stdout.write(
		`${JSON.stringify({ ...spec, baseMiB, peakMiB, peak, curve, base: base.parts, result, download, logs })}\n`,
	);
	await browser.close();
}
await rm(join(out, "downloads"), { recursive: true, force: true });
server.close();
