/** Helpers for browser tests in which the page meets a CLI peer through a local relay hub. */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";
import { RelayHub } from "../relay-hub/hub.ts";
import { bridge, relayArgs } from "./bridge.ts";

const main = fileURLToPath(
	new URL("../../dist/src/cli/main.js", import.meta.url),
);
export const mib = 1024 * 1024;

/** A CLI process with its output; the test ends it if it still runs. */
export function cli(args: readonly string[]) {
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

export const digest = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

/**
 * A local relay hub that the page reaches through its default relay URLs, an empty folder, and a check that the
 * page logs no error.
 */
export const test = base.extend<{
	hub: RelayHub;
	dir: string;
	quiet: undefined;
}>({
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

/**
 * `test` with the local hub in every test, for pages that join a room with no peer: without it the page opens
 * sockets to the public relays, and Firefox logs an error for each one that does not open or that the page closes
 * before it opens.
 */
export const offline = test.extend<{ routed: undefined }>({
	routed: [async ({ hub: _ }, use) => use(undefined), { auto: true }],
});

/** Starts a CLI sender for `file` and returns it with the code that it printed. */
export async function sender(
	file: string,
	hub: RelayHub,
	extra: string[] = [],
) {
	const run = cli([
		"send",
		file,
		"--stun",
		"none",
		...relayArgs(hub),
		...extra,
	]);
	await expect
		.poll(() => run.out.length, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(2);
	return { run, code: run.out[0] ?? "" };
}

/** Opens the page and receives with `code`, as a user who types it. */
export async function enter(page: Page, code: string): Promise<void> {
	await page.goto("/");
	await page.locator("#entry-text").fill(code);
	await page.locator("#entry-text").press("Enter");
}

/** Offers an empty file of `bytes` from the CLI and opens its offer in the page; the CLI reads no byte before an accept. */
export async function offered(
	page: Page,
	dir: string,
	hub: RelayHub,
	bytes: number,
) {
	const file = join(dir, "cli.bin");
	await writeFile(file, "");
	await truncate(file, bytes);
	const send = await sender(file, hub);
	await enter(page, send.code);
	return send;
}

/** A page storage that refuses the page, as Chromium has none; Firefox gets a real private window instead. */
export function deny(): void {
	Object.defineProperty(StorageManager.prototype, "getDirectory", {
		value: async () => {
			throw new DOMException("Security error", "SecurityError");
		},
	});
}

/** A browser without a save dialog, as Firefox is. */
export function undialog(): void {
	delete (Window.prototype as { showSaveFilePicker?: unknown })
		.showSaveFilePicker;
	delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
}
