import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "./peers.ts";
import { site } from "./site.ts";

type Icon = { src: string; sizes: string; type: string; purpose?: string };

const probe = (page: Page) =>
	page.evaluate(() =>
		getComputedStyle(document.body).getPropertyValue("--probe"),
	);

test("the manifest names the page, and its icons load at their stated sizes", async ({
	page,
}) => {
	await page.goto("/");
	const href = await page.locator('link[rel="manifest"]').getAttribute("href");
	const manifest = await page.evaluate(
		async (href) => (await fetch(href ?? "")).json(),
		href,
	);
	expect(manifest).toMatchObject({
		name: "peer-file-send",
		short_name: "PFS",
		id: "./",
		start_url: "./",
		scope: "./",
		display: "standalone",
	});
	await expect(
		page.locator('meta[name="apple-mobile-web-app-title"]'),
	).toHaveAttribute("content", "PFS");
	const icons = manifest.icons as Icon[];
	expect(icons.map((icon) => `${icon.sizes} ${icon.purpose ?? "any"}`)).toEqual(
		["192x192 any", "512x512 any", "512x512 maskable"],
	);
	for (const icon of [
		...icons,
		{
			src:
				(await page
					.locator('link[rel="apple-touch-icon"]')
					.getAttribute("href")) ?? "",
			sizes: "180x180",
		},
	]) {
		const size = await page.evaluate(async (src) => {
			const image = new Image();
			image.src = src;
			await image.decode();
			return `${image.naturalWidth}x${image.naturalHeight}`;
		}, icon.src);
		expect(size, icon.src).toBe(icon.sizes);
	}
});

test("Chromium finds the page installable", async ({ page, browserName }) => {
	test.skip(browserName !== "chromium", "the check uses the Chromium protocol");
	await page.goto("/");
	await page.evaluate(() => navigator.serviceWorker.ready);
	const cdp = await page.context().newCDPSession(page);
	const { errors } = await cdp.send("Page.getAppManifest");
	expect(errors).toEqual([]);
	const { installabilityErrors } = await cdp.send(
		"Page.getInstallabilityErrors",
	);
	expect(installabilityErrors).toEqual([]);
});

test("the service worker keeps the page for offline use, and an online reload gets the new files", async ({
	page,
	dir,
}) => {
	const web = await site(dir, "/pfs/");
	try {
		await page.goto(web.url);
		expect(
			await page.evaluate(
				async () => (await navigator.serviceWorker.ready).scope,
			),
		).toBe(web.url);
		await expect
			.poll(() =>
				page.evaluate(() => navigator.serviceWorker.controller?.scriptURL),
			)
			.toBe(`${web.url}sw.js`);
		expect(await probe(page)).toBe("");
		await appendFile(join(web.root, "style.css"), "body{--probe:2}");
		await page.reload();
		expect(await probe(page)).toBe("2");
		await web.close();
		await page.reload();
		await expect(page.locator("#home h1")).toHaveText(
			/^Share files\s*between devices\.$/,
		);
		await expect(
			page.getByRole("button", { name: "Send a file" }),
		).toBeVisible();
		expect(await probe(page)).toBe("");
	} finally {
		await web.close();
	}
});

test("the service worker deletes only its own older caches, not those of other apps on the origin", async ({
	page,
}) => {
	const others = [
		"peerjet-0123456789abcdef",
		"peer-file-send-x-0123456789abcdef",
	];
	await page.goto("/licenses/peer-file-send.txt");
	await page.evaluate(
		(names) => Promise.all(names.map((name) => caches.open(name))),
		[...others, "peer-file-send-0123456789abcdef"],
	);
	await page.goto("/");
	await expect
		.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
		.toBe(true);
	const kept = await page.evaluate(() => caches.keys());
	expect(kept.filter((name) => !others.includes(name))).toEqual([
		expect.stringMatching(/^peer-file-send-[0-9a-f]{16}$/),
	]);
	expect(kept).not.toContain("peer-file-send-0123456789abcdef");
	expect(kept).toEqual(expect.arrayContaining(others));
});

test("quick reloads under the service worker log no error", async ({
	page,
}) => {
	await page.goto("/");
	await page.evaluate(() => navigator.serviceWorker.ready);
	await expect
		.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
		.toBe(true);
	for (let round = 0; round < 15; round++) {
		await page.evaluate(() => document.title);
		await page.reload();
	}
});

test("the install button shows when the browser offers an install, asks once, and goes after the install", async ({
	page,
}) => {
	await page.goto("/");
	const install = page.getByRole("button", { name: "Install app" });
	await expect(install).toBeHidden();
	const offer = () =>
		page.evaluate(() => {
			const event = Object.assign(
				new Event("beforeinstallprompt", { cancelable: true }),
				{
					prompt: async () => {
						const seen = window as unknown as { asked?: number };
						seen.asked = (seen.asked ?? 0) + 1;
						return { outcome: "accepted" };
					},
				},
			);
			window.dispatchEvent(event);
			return event.defaultPrevented;
		});
	expect(await offer()).toBe(true);
	await expect(install).toBeVisible();
	await install.click();
	expect(
		await page.evaluate(() => (window as unknown as { asked: number }).asked),
	).toBe(1);
	await expect(install).toBeHidden();
	await offer();
	await expect(install).toBeVisible();
	await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
	await expect(install).toBeHidden();
});

test("the install button gives way to Cancel on a transfer screen", async ({
	page,
}) => {
	await page.goto("/");
	await page.evaluate(() => {
		(document.getElementById("install") as HTMLElement).hidden = false;
	});
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
	await expect(page.locator("#install")).toBeHidden();
});

test.describe("on iOS", () => {
	test.use({
		userAgent:
			"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
	});

	test("the install button opens and closes the Add to Home Screen hint", async ({
		page,
	}) => {
		await page.goto("/");
		const install = page.getByRole("button", { name: "Install app" });
		const hint = page.getByText("Add to Home Screen");
		await expect(install).toBeVisible();
		await expect(install).toHaveAttribute("aria-expanded", "false");
		await expect(hint).toBeHidden();
		await install.click();
		await expect(hint).toBeVisible();
		await expect(install).toHaveAttribute("aria-expanded", "true");
		await install.click();
		await expect(hint).toBeHidden();
		await install.click();
		await page.getByRole("button", { name: "Scan QR" }).click();
		await expect(install).toBeHidden();
		await expect(hint).toBeHidden();
	});

	test("a page opened from the home screen shows no install button", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			Object.defineProperty(navigator, "standalone", { value: true }),
		);
		await page.goto("/");
		await expect(page.locator("#install")).toBeHidden();
	});
});
