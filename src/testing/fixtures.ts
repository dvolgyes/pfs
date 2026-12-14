/**
 * Playwright fixtures for pages that use peer-file-send rooms: `quiet` fails a test whose page logs an error, `hub`
 * routes the page's default relays into a local relay hub, and `dir` is an empty folder.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { bridge } from "./bridge.ts";
import { RelayHub } from "./hub.ts";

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
