import { expect, type Page } from "@playwright/test";
import { test } from "./peers.ts";

const widths = [320, 390, 700, 820, 1440];

const scenes = [
	["home", ""],
	["scan", ""],
	["send", "waiting"],
	["send", "moving"],
	["send", "done"],
	["send", "failed"],
	["connect", "looking"],
	["connect", "deciding"],
	["connect", "moving"],
	["connect", "done"],
	["connect", "failed"],
] as const;

/** Shows one screen in one stage with long, realistic content, without a peer. */
function show(page: Page, view: string, stage: string) {
	return page.evaluate(
		({ view, stage }) => {
			const byId = (id: string) => document.getElementById(id) as HTMLElement;
			for (const name of ["home", "scan", "send", "connect"])
				byId(name).hidden = name !== view;
			if (stage !== "") byId(view).dataset.stage = stage;
			byId("cancel").hidden = view === "home";
			byId("install").hidden = false;
			byId("install-hint").hidden = false;
			const name = "quarterly-report-final-version-2026-with-appendix.pdf";
			byId("file-name").textContent = name;
			byId("file-size").textContent = "123.4 MB";
			byId("code").textContent = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-0123";
			byId("sent-text").textContent = "Ann: the notes for the meeting";
			byId("sent-message").hidden = false;
			byId("sent-none").hidden = true;
			byId("connect-code").textContent = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-0123";
			byId("room").hidden = stage !== "looking";
			byId("offer").hidden = stage === "looking";
			byId("offer-name").textContent = name;
			byId("offer-size").textContent = "123.4 MB";
			byId("offer-text").textContent = "Ann: the notes for the meeting";
			byId("offer-message").hidden = false;
			byId("offer-none").hidden = true;
			for (const why of document.querySelectorAll("details")) why.open = true;
			byId("choice").hidden = stage !== "deciding";
			byId("save").hidden = stage !== "done";
			for (const id of ["send-meter", "receive-meter"])
				byId(id).textContent = "41.1 MB of 123.4 MB, 4.2 MB/s, 20 seconds left";
		},
		{ view, stage },
	);
}

/** The page's horizontal overflow, and the visible buttons and links that reach out of the viewport. */
function faults(page: Page) {
	return page.evaluate(() => ({
		overflow:
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
		outside: [...document.querySelectorAll("button, a")]
			.filter((button) => button.checkVisibility())
			.filter((button) => {
				const box = button.getBoundingClientRect();
				return box.left < 0 || box.right > window.innerWidth;
			})
			.map((button) => button.id || button.textContent?.trim()),
	}));
}

for (const width of widths)
	test(`each screen fits ${width} px without horizontal scrolling`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await page.goto("/");
		for (const [view, stage] of scenes) {
			await show(page, view, stage);
			expect(await faults(page), `${view} ${stage}`).toEqual({
				overflow: 0,
				outside: [],
			});
		}
	});

for (const width of [361, 375, 390, 414])
	test(`the brand name stays on one line at ${width} px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		await page.goto("/");
		const lines = await page.locator(".brand").evaluate((brand) => {
			const range = document.createRange();
			range.selectNodeContents(brand.lastChild as Node);
			return new Set([...range.getClientRects()].map((box) => box.top)).size;
		});
		expect(lines).toBe(1);
	});
