/** Helpers for browser tests in which the page meets a CLI peer through a local relay hub. */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { relayArgs } from "../../src/testing/bridge.ts";
import type { RelayHub } from "../../src/testing/hub.ts";

export { offline, test } from "../../src/testing/fixtures.ts";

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
