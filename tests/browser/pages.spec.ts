import { expect } from "@playwright/test";
import { test } from "./peers.ts";
import { site } from "./site.ts";

const notices = [
	"licenses/peer-file-send.txt",
	"licenses/zxing-wasm-cpp.txt",
	"licenses/zxing-cpp.txt",
	"licenses/trystero.txt",
	"fonts/OFL.txt",
];

test("the page works under the /pfs/ path of GitHub Pages, and ships the licence texts", async ({
	page,
	dir,
}) => {
	const web = await site(dir, "/pfs/");
	try {
		const failed: string[] = [];
		page.on("response", (response) => {
			if (response.status() >= 400)
				failed.push(`${response.status()} ${response.url()}`);
		});
		await page.goto(web.url);
		await expect(page.locator("#home h1")).toBeVisible();
		expect(
			await page.evaluate(
				async () => (await navigator.serviceWorker.ready).scope,
			),
		).toBe(web.url);
		expect(
			await page.evaluate(async () => {
				await document.fonts.ready;
				return [400, 700].map((weight) =>
					document.fonts.check(`${weight} 16px "DM Sans"`),
				);
			}),
		).toEqual([true, true]);
		const listed = await page.evaluate(async () => {
			const data = await (await fetch("src/core/licenses.json")).json();
			return [
				...data.direct.flatMap(
					(part: { text?: string; indirect: object[] }) => [
						part,
						...part.indirect,
					],
				),
				...data.bundled,
			]
				.map((part: { text?: string }) => part.text)
				.filter((text: string | undefined) => text !== undefined);
		});
		expect(listed.length).toBeGreaterThan(40);
		const sizes = await page.evaluate(
			(paths) =>
				Promise.all(
					paths.map(async (path) => {
						const response = await fetch(path);
						return `${response.status} ${(await response.text()).length > 100}`;
					}),
				),
			[
				"manifest.webmanifest",
				"icons/192.png",
				"icons/apple-180.png",
				"icon.svg",
				...new Set([...notices, ...listed]),
			],
		);
		expect(sizes).toEqual(sizes.map(() => "200 true"));
		expect(failed).toEqual([]);
	} finally {
		await web.close();
	}
});
