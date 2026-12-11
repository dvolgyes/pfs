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
