import { expect } from "@playwright/test";
import type { Notice } from "../../src/core/notice.ts";
import { test } from "./peers.ts";

test.use({ serviceWorkers: "block" });

const inventory = async (page: import("@playwright/test").Page) =>
	(await (await page.request.get("src/core/licenses.json")).json()) as Notice;

test("the help button explains the page, links to the motivation and lists every licence", async ({
	page,
}) => {
	await page.goto("/");
	const notice = await inventory(page);
	const open = page.getByRole("button", { name: "How it works" });
	await open.click();
	const help = page.getByRole("dialog", { name: "How it works" });
	await expect(help).toBeVisible();
	await expect(help).toContainText("one receiver");
	await expect(help).toContainText("new link");
	await expect(help).toContainText("Google Drive");
	const why = help.getByRole("link", { name: /xkcd/ });
	await expect(why).toHaveAttribute("href", "https://xkcd.com/949/");
	await expect(why).toHaveAttribute("target", "_blank");
	await expect(why).toHaveAttribute("rel", "noopener noreferrer");

	const list = help.locator("#licenses");
	await expect(list.locator("li").first()).toBeVisible();
	const entries = await list.evaluate((root) =>
		[...root.querySelectorAll(":scope > ul:first-of-type > li")].map(
			(item) => ({
				head: item.firstElementChild?.textContent,
				nested: [...item.querySelectorAll("ul > li")].map(
					(inner) => inner.textContent,
				),
			}),
		),
	);
	expect(entries).toEqual(
		notice.direct.map((part) => ({
			head: `${part.name} ${part.version}, ${part.license}`,
			nested: part.indirect.map(
				(inner) => `${inner.name} ${inner.version}, ${inner.license}`,
			),
		})),
	);
	for (const extra of notice.bundled)
		await expect(list).toContainText(`${extra.name}, ${extra.license}`);
	await expect(list).toContainText(notice.project.copyright);
	const hrefs = await list
		.locator("a")
		.evaluateAll((links) =>
			links.map((link) => (link as HTMLAnchorElement).href),
		);
	const texts = [
		notice.project,
		...notice.direct,
		...notice.direct.flatMap((part) => part.indirect),
		...notice.bundled,
	].filter((part) => part.text !== undefined);
	expect(hrefs).toHaveLength(texts.length);
	for (const href of hrefs)
		expect((await page.request.get(href)).status(), href).toBe(200);

	await page.keyboard.press("Escape");
	await expect(help).toBeHidden();
	await expect(open).toBeFocused();
	for (const name of ["Close", "Close the help"]) {
		await open.click();
		await expect(
			help.getByRole("button", { name: "Close the help" }),
		).toBeFocused();
		await help.getByRole("button", { name, exact: true }).click();
		await expect(help).toBeHidden();
	}
});

test("the header links to the source on GitHub, and the help sends command-line users there", async ({
	page,
}) => {
	await page.goto("/");
	const source = page
		.locator("header")
		.getByRole("link", { name: "Source code on GitHub" });
	await expect(source).toBeVisible();
	await expect(source).toHaveAttribute(
		"href",
		"https://github.com/dvolgyes/pfs/tree/main",
	);
	await expect(source).toHaveAttribute("target", "_blank");
	await expect(source).toHaveAttribute("rel", "noopener noreferrer");

	await page.getByRole("button", { name: "How it works" }).click();
	const help = page.getByRole("dialog", { name: "How it works" });
	await expect(help).toContainText("command-line tool");
	const usage = help.getByRole("link", { name: "on GitHub" });
	await expect(usage).toHaveAttribute(
		"href",
		"https://github.com/dvolgyes/pfs/tree/main#command-line",
	);
	await expect(usage).toHaveAttribute("target", "_blank");
	await expect(usage).toHaveAttribute("rel", "noopener noreferrer");
});

for (const [width, shown] of [
	[390, "mark"],
	[1440, "lockup"],
] as const)
	test(`the GitHub link shows the ${shown} at ${width} px, white on dark and black on light`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await page.goto("/");
		const source = page.locator("#source");
		const hidden = shown === "mark" ? "lockup" : "mark";
		await expect(source.locator(`svg.${shown}`)).toBeVisible();
		await expect(source.locator(`svg.${hidden}`)).toBeHidden();
		const fill = () =>
			source
				.locator(`svg.${shown}`)
				.evaluate((svg) => getComputedStyle(svg).fill);
		for (const [theme, color] of [
			["dark", "rgb(255, 255, 255)"],
			["light", "rgb(0, 0, 0)"],
		]) {
			await page.evaluate((theme) => {
				document.documentElement.dataset.theme = theme;
			}, theme);
			expect(await fill(), theme).toBe(color);
		}
	});

test("a licence list in another format shows an error and no entries", async ({
	page,
}) => {
	await page.route("**/src/core/licenses.json", (route) =>
		route.fulfill({
			contentType: "application/json",
			body: JSON.stringify({ project: { name: "<b>x</b>" }, direct: [] }),
		}),
	);
	await page.goto("/");
	await page.getByRole("button", { name: "How it works" }).click();
	const list = page.locator("#licenses");
	await expect(list).toHaveText("The licence list did not load.");
	await expect(list.locator("li")).toHaveCount(0);
});

test("a licence path that leaves the page gets no link", async ({ page }) => {
	await page.goto("/");
	const notice = await inventory(page);
	const bad = {
		...notice,
		project: { ...notice.project, text: "javascript:alert(1)" },
		bundled: notice.bundled.map((extra) => ({
			...extra,
			text: "https://example.com/x.txt",
		})),
	};
	await page.route("**/src/core/licenses.json", (route) =>
		route.fulfill({
			contentType: "application/json",
			body: JSON.stringify(bad),
		}),
	);
	await page.reload();
	await page.getByRole("button", { name: "How it works" }).click();
	const list = page.locator("#licenses");
	await expect(list).toContainText(notice.project.copyright);
	const hrefs = await list
		.locator("a")
		.evaluateAll((links) =>
			links.map((link) => (link as HTMLAnchorElement).href),
		);
	expect(hrefs.length).toBeGreaterThan(0);
	for (const href of hrefs)
		expect(new URL(href).origin).toBe(new URL(page.url()).origin);
	await expect(list).toContainText(`${notice.bundled[0]?.name}`);
});

for (const width of [320, 1440])
	test(`the open help fits ${width} px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 700 });
		await page.goto("/");
		await page.getByRole("button", { name: "How it works" }).click();
		const help = page.getByRole("dialog", { name: "How it works" });
		await expect(help.locator("#licenses li").first()).toBeVisible();
		const box = await help.evaluate((node) => {
			const rect = node.getBoundingClientRect();
			return {
				inside:
					rect.left >= 0 &&
					rect.right <= innerWidth &&
					rect.top >= 0 &&
					rect.bottom <= innerHeight,
				wide: node.scrollWidth - node.clientWidth,
			};
		});
		expect(box).toEqual({ inside: true, wide: 0 });
	});
