import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
	deny,
	digest,
	enter,
	mib,
	offered,
	sender,
	test,
	undialog,
} from "./peers.ts";

const databases = (page: Page) =>
	page.evaluate(() =>
		indexedDB
			.databases()
			.then((list) =>
				list
					.map((entry) => entry.name ?? "")
					.filter((name) => name.startsWith("peer-file-send/incoming/")),
			),
	);

test.use({
	launchOptions: {
		firefoxUserPrefs: { "browser.privatebrowsing.autostart": true },
	},
});

test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page, browserName }) => {
	await page.addInitScript(undialog);
	if (browserName === "chromium") await page.addInitScript(deny);
});

test("a private window receives into the page database, deletes the database once the file is complete, and starts the download", async ({
	page,
	hub,
	dir,
}) => {
	const data = randomBytes(8 * mib);
	const file = join(dir, "cli.bin");
	await writeFile(file, data);
	const send = await sender(file, hub);
	const download = page.waitForEvent("download", { timeout: 90_000 });
	try {
		await enter(page, send.code);
		expect(
			await page.evaluate(() =>
				navigator.storage.getDirectory().then(
					() => "allowed",
					(error: Error) => error.name,
				),
			),
		).toBe("SecurityError");
		await page
			.getByRole("button", { name: "Accept file" })
			.click({ timeout: 60_000 });
		await expect(page.locator("#offer-warning")).toBeHidden();
		await expect(page.locator("#save")).toBeVisible({ timeout: 60_000 });
		expect(await send.run.exit, send.run.err.join("")).toBe(0);
	} finally {
		send.run.child.kill("SIGKILL");
		await test.info().attach("sender", { body: send.run.err.join("") });
	}
	const saved = await download;
	expect(saved.suggestedFilename()).toBe("cli.bin");
	expect(digest(await readFile((await saved.path()) ?? ""))).toBe(digest(data));
	expect(await databases(page)).toEqual([]);
	const again = page.waitForEvent("download");
	await page.getByRole("button", { name: "Save the file" }).click();
	expect(digest(await readFile((await (await again).path()) ?? ""))).toBe(
		digest(data),
	);
	await page.getByRole("button", { name: "Done" }).click();
	expect(await databases(page)).toEqual([]);
});

test("a private window asks without a warning for a file of 512 MB", async ({
	page,
	hub,
	dir,
}) => {
	const send = await offered(page, dir, hub, 512_000_000);
	try {
		await expect(page.locator("#choice")).toBeVisible({ timeout: 60_000 });
		await expect(page.locator("#offer-warning")).toBeHidden();
		await page.getByRole("button", { name: "Decline" }).click();
		expect(await send.run.exit).toBe(1);
	} finally {
		send.run.child.kill("SIGKILL");
	}
});

test("a private window asks with a memory warning for a file over 512 MB, up to 2 GB", async ({
	page,
	hub,
	dir,
}) => {
	const send = await offered(page, dir, hub, 2_000_000_000);
	try {
		await expect(page.locator("#choice")).toBeVisible({ timeout: 60_000 });
		await expect(page.locator("#offer-warning")).toHaveText(
			"Warning: in private mode, the maximum file size is 2 GB; below 512 MB is recommended. Your file is 2 GB, so the browser might run out of memory.",
		);
		await expect(
			page.getByRole("button", { name: "Accept file" }),
		).toBeEnabled();
		await page.getByRole("button", { name: "Decline" }).click();
		expect(await send.run.exit).toBe(1);
	} finally {
		send.run.child.kill("SIGKILL");
	}
});

test("a private window refuses a file over 2 GB, without asking", async ({
	page,
	hub,
	dir,
}) => {
	const send = await offered(page, dir, hub, 2_100_000_000);
	try {
		await expect(page.locator("#receive-status")).toHaveText(
			"The file is 2.1 GB. For technical reasons, a private window can receive at most 2 GB. Open the page in a normal, non-private window, or receive the file with the command-line tool.",
			{ timeout: 60_000 },
		);
		await expect(page.locator("#choice")).toBeHidden();
		await expect(page.locator("#offer-warning")).toBeHidden();
		expect(await send.run.exit).toBe(1);
	} finally {
		send.run.child.kill("SIGKILL");
	}
});
