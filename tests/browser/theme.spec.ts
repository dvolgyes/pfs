import { expect, type Page } from "@playwright/test";
import { test } from "./peers.ts";

const theme = (page: Page) =>
	page.evaluate(() => document.documentElement.dataset.theme);

for (const scheme of ["light", "dark"] as const)
	test(`follows the ${scheme} system theme without a saved choice, also when it changes`, async ({
		page,
	}) => {
		const other = scheme === "light" ? "dark" : "light";
		await page.emulateMedia({ colorScheme: scheme });
		await page.goto("/");
		expect(await theme(page)).toBe(scheme);
		await expect(
			page.getByRole("button", { name: `Switch to ${other} theme` }),
		).toBeVisible();
		await page.emulateMedia({ colorScheme: other });
		await expect.poll(() => theme(page)).toBe(other);
		await expect(
			page.getByRole("button", { name: `Switch to ${scheme} theme` }),
		).toBeVisible();
		expect(await page.evaluate(() => localStorage.length)).toBe(0);
	});

test("keeps a toggled theme across a reload, against the system theme", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/");
	await page.getByRole("button", { name: "Switch to dark theme" }).click();
	expect(await theme(page)).toBe("dark");
	await page.reload();
	expect(await theme(page)).toBe("dark");
	await expect(
		page.getByRole("button", { name: "Switch to light theme" }),
	).toBeVisible();
	expect(await page.evaluate(() => Object.keys(localStorage).join(","))).toBe(
		"peer-file-send.theme",
	);
});

async function pick(page: Page): Promise<void> {
	await page.locator("#pick").setInputFiles({
		name: "notes.txt",
		mimeType: "text/plain",
		buffer: Buffer.alloc(100),
	});
}

test("keeps the chosen key kind across a reload", async ({
	page,
	hub: _relays,
}) => {
	await page.goto("/");
	await pick(page);
	await page.getByLabel("Transfer key").selectOption({ label: "Words" });
	await expect(page.locator("#words li")).toHaveCount(4);
	await page.reload();
	await pick(page);
	await expect(page.getByLabel("Transfer key")).toHaveValue("words");
	await expect(page.locator("#words li")).toHaveCount(4);
	await expect(page.locator("#code")).toBeHidden();
	expect(await page.evaluate(() => localStorage["peer-file-send.key"])).toBe(
		"words",
	);
});

test("an unknown saved key kind gives a 128-bit key", async ({
	page,
	hub: _relays,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem("peer-file-send.key", "96"),
	);
	await page.goto("/");
	await pick(page);
	await expect(page.getByLabel("Transfer key")).toHaveValue("128");
	await expect(page.locator("#code")).toHaveText(
		/^[0-9A-Z]{4}(-[0-9A-Z]{4}){6}$/,
	);
});

test("a saved light choice ignores a dark system theme", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.addInitScript(() =>
		localStorage.setItem("peer-file-send.theme", "light"),
	);
	await page.goto("/");
	expect(await theme(page)).toBe("light");
	await page.emulateMedia({ colorScheme: "light" });
	await page.emulateMedia({ colorScheme: "dark" });
	expect(await theme(page)).toBe("light");
});

const bar = (page: Page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('meta[name="theme-color"]')].map(
			(meta) =>
				`${meta.getAttribute("media") ?? "all"} ${meta.getAttribute("content")}`,
		),
	);
const ink = "all #10192c";
const paper = "all #edf1fb";

test("the browser bar takes the saved theme's colour, and the toggle changes it", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.addInitScript(() =>
		localStorage.setItem("peer-file-send.theme", "dark"),
	);
	await page.goto("/");
	expect(await bar(page)).toEqual([ink]);
	await page.getByRole("button", { name: "Switch to light theme" }).click();
	expect(await bar(page)).toEqual([paper]);
});

test("without a saved theme the browser bar follows the system theme", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto("/");
	expect(await bar(page)).toEqual([ink]);
	await page.emulateMedia({ colorScheme: "light" });
	await expect.poll(() => bar(page)).toEqual([paper]);
});

/** The WCAG contrast ratio of each control's text (buttons, disclosure summaries and links) against its background. */
const contrasts = (page: Page) =>
	page.evaluate(() => {
		type Rgb = readonly [number, number, number];
		type Rgba = readonly [number, number, number, number];
		const parse = (text: string): Rgba => {
			const [r, g, b, a = 1] = text.match(/[\d.]+/g)?.map(Number) ?? [];
			if (!/^rgba?\(/.test(text) || b === undefined)
				throw new Error(`unknown color ${text}`);
			return [r ?? 0, g ?? 0, b, a];
		};
		const over = ([r, g, b, a]: Rgba, base: Rgb): Rgb => [
			a * r + (1 - a) * base[0],
			a * g + (1 - a) * base[1],
			a * b + (1 - a) * base[2],
		];
		const linear = (value: number) => {
			const c = value / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		};
		const luminance = ([r, g, b]: Rgb) =>
			0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
		return [...document.querySelectorAll("button, summary, a")].map(
			(button) => {
				const layers: Rgba[] = [];
				for (
					let node: Element | null = button;
					node !== null && layers.at(-1)?.[3] !== 1;
					node = node.parentElement
				) {
					const layer = parse(getComputedStyle(node).backgroundColor);
					if (layer[3] > 0) layers.push(layer);
				}
				const back = layers.reduceRight<Rgb>(
					(base, top) => over(top, base),
					[255, 255, 255],
				);
				const text = luminance(
					over(parse(getComputedStyle(button).color), back),
				);
				const ground = luminance(back);
				const ratio =
					(Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05);
				return {
					button: button.id || button.textContent?.trim() || button.outerHTML,
					ratio: Math.round(ratio * 100) / 100,
				};
			},
		);
	});

for (const scheme of ["light", "dark"] as const)
	test(`every control's text is readable in the ${scheme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		await page.goto("/");
		await page.getByRole("button", { name: "How it works" }).click();
		await expect(page.locator("#licenses a").first()).toBeVisible();
		const all = await contrasts(page);
		expect(all.length).toBeGreaterThan(40);
		expect(all.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
	});
