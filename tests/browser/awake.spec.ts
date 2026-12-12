import { randomBytes } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { offered, test } from "./peers.ts";

interface Wake {
	asked(): number;
	held(): number;
	drop(): void;
}

/** A screen wake lock that counts the locks it gives, and drops them all on `drop`, as a browser does on hiding. */
function stub(): void {
	const locks: { released: boolean; end(): void }[] = [];
	const wake: Wake = {
		asked: () => locks.length,
		held: () => locks.filter((lock) => !lock.released).length,
		drop: () => {
			for (const lock of locks) lock.end();
		},
	};
	(window as unknown as { wake: Wake }).wake = wake;
	Object.defineProperty(navigator, "wakeLock", {
		configurable: true,
		value: {
			request: async () => {
				const heard: (() => void)[] = [];
				const lock = {
					released: false,
					end: () => {
						if (lock.released) return;
						lock.released = true;
						for (const listener of heard) listener();
					},
					release: async () => lock.end(),
					addEventListener: (_type: string, listener: () => void) =>
						heard.push(listener),
				};
				locks.push(lock);
				return lock;
			},
		},
	});
}

const lit = (page: Page, flow: string) =>
	page.locator(`#${flow}`).getByText("The screen stays on");

const wake = (page: Page) => ({
	asked: () =>
		page.evaluate(() => (window as unknown as { wake: Wake }).wake.asked()),
	held: () =>
		page.evaluate(() => (window as unknown as { wake: Wake }).wake.held()),
	drop: () =>
		page.evaluate(() => (window as unknown as { wake: Wake }).wake.drop()),
});

test.beforeEach(async ({ page }) => {
	await page.addInitScript(stub);
});

test("the page keeps the screen on while it offers a file, asks again after a drop and a tap, and lets go on cancel", async ({
	page,
	hub: _relays,
}) => {
	const lock = wake(page);
	await page.goto("/");
	expect(await lock.held()).toBe(0);
	await page.locator("#pick").setInputFiles({
		name: "page.bin",
		mimeType: "application/octet-stream",
		buffer: randomBytes(1024),
	});
	await expect(page.locator("#code")).not.toBeEmpty();
	await expect.poll(lock.held).toBe(1);
	await expect(lit(page, "send")).toBeVisible();
	await lock.drop();
	await expect(lit(page, "send")).toBeHidden();
	await page.locator("#code").click();
	await expect.poll(lock.asked).toBe(2);
	expect(await lock.held()).toBe(1);
	await expect(lit(page, "send")).toBeVisible();
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect.poll(lock.held).toBe(0);
	await expect(lit(page, "send")).toBeHidden();
});

test("the page does not say that the screen stays on when the browser refuses the lock", async ({
	page,
	hub: _relays,
}) => {
	await page.addInitScript(() =>
		Object.defineProperty(navigator, "wakeLock", {
			configurable: true,
			value: { request: () => Promise.reject(new Error("NotAllowedError")) },
		}),
	);
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "page.bin",
		mimeType: "application/octet-stream",
		buffer: randomBytes(1024),
	});
	await expect(page.locator("#code")).not.toBeEmpty();
	await page.locator("#code").click();
	await expect(
		page.getByText("Keep this tab open until the transfer finishes."),
	).toBeVisible();
	await expect(lit(page, "send")).toBeHidden();
});

test("the page keeps the screen on while it receives, asks again when it is visible again, and lets go when the transfer ends", async ({
	page,
	hub,
	dir,
}) => {
	const lock = wake(page);
	const send = await offered(page, dir, hub, 1024);
	try {
		await expect(page.getByRole("button", { name: "Accept file" })).toBeVisible(
			{
				timeout: 60_000,
			},
		);
		expect(await lock.held()).toBe(1);
		await expect(lit(page, "connect")).toBeVisible();
		await lock.drop();
		await expect(lit(page, "connect")).toBeHidden();
		await page.evaluate(() =>
			document.dispatchEvent(new Event("visibilitychange")),
		);
		await expect.poll(lock.asked).toBe(2);
		expect(await lock.held()).toBe(1);
		await expect(lit(page, "connect")).toBeVisible();
		await page.getByRole("button", { name: "Decline" }).click();
		await expect(page.locator("#receive-status")).toHaveText(
			"Declined. No file was transferred.",
		);
		await expect.poll(lock.held).toBe(0);
		await expect(lit(page, "connect")).toBeHidden();
		expect(await send.run.exit).toBe(1);
	} finally {
		send.run.child.kill("SIGKILL");
	}
});
