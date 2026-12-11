import { expect, type Page, test } from "@playwright/test";

const theme = (page: Page) =>
	page.evaluate(() => document.documentElement.dataset.theme);

async function choose(page: Page, name: string): Promise<void> {
	await page.locator("#settings label").filter({ hasText: name }).click();
	await expect(page.getByLabel(name)).toBeChecked();
}

for (const scheme of ["light", "dark"] as const)
	test(`follows the ${scheme} system theme without a saved choice`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		await page.goto("/");
		expect(await theme(page)).toBe(scheme);
		await expect(page.locator(`input[value="system"]`)).toBeChecked();
	});

test("keeps a chosen theme across a reload, against the system theme", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/");
	await page.getByRole("button", { name: "Settings" }).click();
	await choose(page, "Dark");
	expect(await theme(page)).toBe("dark");
	await page.reload();
	expect(await theme(page)).toBe("dark");
	await page.getByRole("button", { name: "Settings" }).click();
	await expect(page.getByLabel("Dark")).toBeChecked();
	expect(await page.evaluate(() => Object.keys(localStorage).join(","))).toBe(
		"peer-file-send.theme",
	);
});

test("follows system changes again after the System choice", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/");
	await page.getByRole("button", { name: "Settings" }).click();
	await choose(page, "Dark");
	await choose(page, "System");
	expect(await theme(page)).toBe("light");
	await page.emulateMedia({ colorScheme: "dark" });
	await expect.poll(() => theme(page)).toBe("dark");
	expect(await page.evaluate(() => localStorage.length)).toBe(0);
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

/** The WCAG contrast ratio of each button's text against the background it is painted on. */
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
		return [...document.querySelectorAll("button")].map((button) => {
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
			const text = luminance(over(parse(getComputedStyle(button).color), back));
			const ground = luminance(back);
			const ratio =
				(Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05);
			return {
				button: button.id || button.textContent?.trim() || button.outerHTML,
				ratio: Math.round(ratio * 100) / 100,
			};
		});
	});

for (const scheme of ["light", "dark"] as const)
	test(`every button's text is readable in the ${scheme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		await page.goto("/");
		const all = await contrasts(page);
		expect(all.length).toBeGreaterThan(5);
		expect(all.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
	});
