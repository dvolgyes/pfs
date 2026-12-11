import { randomBytes } from "node:crypto";
import { readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { digest, enter, mib, sender, test, undialog } from "./peers.ts";

/** A page storage that refuses the page, as Chromium has none; Firefox gets a real private window instead. */
function deny(): void {
	Object.defineProperty(StorageManager.prototype, "getDirectory", {
		value: async () => {
			throw new DOMException("Security error", "SecurityError");
		},
	});
}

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

test("a window that denies the page storage receives into memory and offers the download", async ({
	page,
	hub,
	dir,
}) => {
	const data = randomBytes(8 * mib);
	const file = join(dir, "cli.bin");
	await writeFile(file, data);
	const send = await sender(file, hub);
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
			.getByRole("button", { name: "Accept" })
			.click({ timeout: 60_000 });
		await expect(page.locator("#save")).toBeVisible({ timeout: 60_000 });
		expect(await send.run.exit, send.run.err.join("")).toBe(0);
	} finally {
		send.run.child.kill("SIGKILL");
		await test.info().attach("sender", { body: send.run.err.join("") });
	}
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Save the file" }).click();
	const saved = await download;
	expect(saved.suggestedFilename()).toBe("cli.bin");
	expect(digest(await readFile((await saved.path()) ?? ""))).toBe(digest(data));
});

test("a window that denies the page storage refuses a file over the memory limit, without asking", async ({
	page,
	hub,
	dir,
}) => {
	const file = join(dir, "cli.bin");
	await writeFile(file, "");
	await truncate(file, 256 * mib + 10_000_000);
	const send = await sender(file, hub);
	try {
		await enter(page, send.code);
		await expect(page.locator("#receive-status")).toHaveText(
			"The file needs 278.4 MB. This window does not let the page store files, so the page keeps at most 268.4 MB in memory. Open the page in a normal window, or receive it with the command-line tool.",
			{ timeout: 60_000 },
		);
		await expect(page.locator("#choice")).toBeHidden();
		expect(await send.run.exit).toBe(1);
	} finally {
		send.run.child.kill("SIGKILL");
	}
});
