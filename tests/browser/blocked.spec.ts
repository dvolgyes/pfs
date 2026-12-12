import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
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

/** A database that refuses the page, as Firefox does when the user blocks site data. */
function block(): void {
	Object.defineProperty(IDBFactory.prototype, "open", {
		value: () => {
			throw new DOMException("The operation is insecure.", "SecurityError");
		},
	});
}

test.use({
	launchOptions: {
		firefoxUserPrefs: { "network.cookie.cookieBehavior": 2 },
	},
});

test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page, browserName }) => {
	await page.addInitScript(undialog);
	if (browserName === "chromium") {
		await page.addInitScript(deny);
		await page.addInitScript(block);
	}
});

test("a window that blocks site data receives into memory and starts the download", async ({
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
			await page.evaluate(() => {
				try {
					indexedDB.open("probe");
					return "allowed";
				} catch (error) {
					return (error as Error).name;
				}
			}),
		).toBe("SecurityError");
		await page
			.getByRole("button", { name: "Accept file" })
			.click({ timeout: 60_000 });
		await expect(page.locator("#save")).toBeVisible({ timeout: 60_000 });
		expect(await send.run.exit, send.run.err.join("")).toBe(0);
	} finally {
		send.run.child.kill("SIGKILL");
		await test.info().attach("sender", { body: send.run.err.join("") });
	}
	const saved = await download;
	expect(saved.suggestedFilename()).toBe("cli.bin");
	expect(digest(await readFile((await saved.path()) ?? ""))).toBe(digest(data));
});

test("a window that blocks site data refuses a file over the memory limit, without asking", async ({
	page,
	hub,
	dir,
}) => {
	const send = await offered(page, dir, hub, 256 * mib + 10_000_000);
	try {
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
