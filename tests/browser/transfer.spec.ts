import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import { kinds, RelayHub } from "../relay-hub/hub.ts";
import { bridge, relayArgs } from "./bridge.ts";

const main = fileURLToPath(
	new URL("../../dist/src/cli/main.js", import.meta.url),
);
const mib = 1024 * 1024;

/** A CLI process with its output; the test ends it if it still runs. */
function cli(args: readonly string[]) {
	const child = spawn(process.execPath, [main, ...args], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	const out: string[] = [];
	const err: string[] = [];
	child.stdout.setEncoding("utf8").on("data", (text: string) => {
		out.push(...text.split("\n").filter(Boolean));
	});
	child.stderr.setEncoding("utf8").on("data", (text: string) => {
		err.push(text);
	});
	const exit = once(child, "exit").then(([code]) => code as number | null);
	return { child, out, err, exit };
}

const digest = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

/**
 * A local relay hub that the page reaches through its default relay URLs, an empty folder, and a check that the
 * page logs no error.
 */
const test = base.extend<{ hub: RelayHub; dir: string; quiet: undefined }>({
	quiet: [
		async ({ page }, use) => {
			const seen: string[] = [];
			page.on("pageerror", (error) => seen.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") seen.push(message.text());
			});
			await use(undefined);
			expect(seen).toEqual([]);
		},
		{ auto: true },
	],
	hub: async ({ context }, use) => {
		const hub = await RelayHub.start(5);
		await bridge(context, hub);
		await use(hub);
		await hub.close();
	},
	// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures that a fixture needs from this pattern.
	dir: async ({}, use) => {
		const dir = await mkdtemp(join(tmpdir(), "peer-file-send-web-"));
		await use(dir);
		await rm(dir, { recursive: true, force: true });
	},
});

test.describe.configure({ timeout: 120_000 });

test("the page sends a file to the CLI, with progress", async ({
	page,
	hub,
	dir,
}) => {
	const data = randomBytes(8 * mib);
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "page.bin",
		mimeType: "application/octet-stream",
		buffer: data,
	});
	await expect(page.locator("#code")).not.toBeEmpty();
	const code = (await page.locator("#code").textContent()) ?? "";
	const receiver = cli([
		"receive",
		code,
		"--yes",
		"--max-bytes",
		String(data.length),
		"-o",
		dir,
		"--stun",
		"none",
		...relayArgs(hub),
	]);
	try {
		await expect(page.locator("#send-progress")).toBeVisible({
			timeout: 60_000,
		});
		await expect(page.locator("#send-status")).toHaveText("Sent.", {
			timeout: 60_000,
		});
		expect(await receiver.exit, receiver.err.join("")).toBe(0);
	} finally {
		receiver.child.kill("SIGKILL");
		await test.info().attach("receiver", { body: receiver.err.join("") });
		await test.info().attach("relays", {
			body: JSON.stringify(
				kinds.flatMap((kind) =>
					hub.urls(kind).map((url) => [url, hub.stats(url)]),
				),
			),
		});
	}
	expect(await readdir(dir)).toEqual(["page.bin"]);
	expect(digest(await readFile(join(dir, "page.bin")))).toBe(digest(data));
	expect(await page.locator("#send-progress").getAttribute("value")).toBe(
		String(data.length),
	);
});

test.describe("the progress view", () => {
	test.use({ locale: "en-US" });

	test("shows the share, the speed and the time left, and only the share at the end", async ({
		page,
	}) => {
		await page.goto("/");
		const lines = await page.evaluate(async () => {
			const url = "/src/web/progress.js";
			const { report } = await import(url);
			const view = {
				status: document.getElementById("send-status"),
				bar: document.getElementById("send-progress") as HTMLProgressElement,
				meter: document.getElementById("send-meter"),
			};
			let time = 0;
			const shown = report(view, () => time);
			const seen: unknown[] = [];
			shown.progress(0, 10_000_000);
			time = 1000;
			shown.progress(2_000_000, 10_000_000);
			seen.push(view.meter?.textContent, view.bar.value, view.bar.hidden);
			time = 1100;
			shown.progress(3_000_000, 10_000_000);
			seen.push(view.meter?.textContent, view.bar.value);
			time = 5000;
			shown.progress(10_000_000, 10_000_000);
			seen.push(view.meter?.textContent);
			return seen;
		});
		expect(lines).toEqual([
			"20% of 10 MB, 2 MB/s, 4 seconds left",
			2_000_000,
			false,
			"20% of 10 MB, 2 MB/s, 4 seconds left",
			3_000_000,
			"100% of 10 MB",
		]);
	});
});
