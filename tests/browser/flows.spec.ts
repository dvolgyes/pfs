import { expect, type Page, test } from "@playwright/test";
import { create, group } from "../../src/core/id.ts";

const problems = new WeakMap<Page, string[]>();

test.beforeEach(({ page }) => {
	const seen: string[] = [];
	problems.set(page, seen);
	page.on("pageerror", (error) => seen.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") seen.push(message.text());
	});
});

test.afterEach(({ page }) => {
	expect(problems.get(page)).toEqual([]);
});

async function decode(page: Page): Promise<string> {
	const image = (await page.locator("#ticket").screenshot()).toString("base64");
	return page.evaluate(async (data) => {
		const { BarcodeDetector, prepareZXingModule } = await import(
			"barcode-detector/ponyfill"
		);
		prepareZXingModule({
			overrides: {
				locateFile: (file: string, prefix: string) =>
					file.endsWith(".wasm")
						? new URL(`vendor/${file}`, document.baseURI).href
						: prefix + file,
			},
		});
		const bitmap = await createImageBitmap(
			new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]),
		);
		const found = await new BarcodeDetector({ formats: ["qr_code"] }).detect(
			bitmap,
		);
		return found.map((code) => code.rawValue).join("\n");
	}, image);
}

const words = (page: Page, list: string) =>
	page.locator(`#${list} li`).allTextContents();

test("send shows a scannable ticket for each key size", async ({ page }) => {
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "notes (x).txt",
		mimeType: "text/plain",
		buffer: Buffer.alloc(1500),
	});
	await expect(
		page.getByRole("heading", { name: "Waiting for receiver" }),
	).toBeVisible();
	await expect(page.locator("#file-name")).toHaveText("notes (x).txt");
	await expect(page.locator("#file-size")).toHaveText(/1\.5\s*kB/);
	for (const [label, length] of [
		["128 bits", 28],
		["64 bits", 16],
	] as const) {
		await page.getByLabel("Transfer key").selectOption({ label });
		await expect(page.locator("#code")).toHaveText(
			new RegExp(`^[0-9A-Z]{4}(-[0-9A-Z]{1,4}){${Math.ceil(length / 4) - 1}}$`),
		);
		const code = (await page.locator("#code").textContent())?.replaceAll(
			"-",
			"",
		);
		const scanned = await decode(page);
		expect(scanned.toLowerCase()).toBe(
			`http://127.0.0.1:4173/#${code}`.toLowerCase(),
		);
	}
	await page.getByLabel("Transfer key").selectOption({ label: "Words" });
	await expect(page.locator("#words li")).toHaveCount(4);
	await expect(page.locator("#code")).toBeHidden();
});

test("send shows why it cannot offer a file name, and no ticket", async ({
	page,
}) => {
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "notes <b>x</b>.txt",
		mimeType: "text/plain",
		buffer: Buffer.alloc(1500),
	});
	await expect(
		page.getByRole("heading", { name: "File not sent" }),
	).toBeVisible();
	await expect(page.locator("#file-name")).toHaveText("notes <b>x</b>.txt");
	await expect(page.locator("#send-status")).toHaveText(
		/^The file name is empty or has characters that are not allowed/,
	);
	await expect(page.locator("#qr")).toBeHidden();
	await expect(page.getByRole("button", { name: "Cancel" })).toBeHidden();
});

test("receive reads a phrase with a typo and shows the words", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByLabel("Receive a file").click();
	await expect(page.locator("#entry-text")).toBeFocused();
	await page.keyboard.type("qattle, ability able-about");
	await expect(page.locator("#feedback")).toHaveText(
		"Reading: battle ability able about",
	);
	await page.keyboard.press("Enter");
	await expect(
		page.getByRole("heading", { name: "Looking for the sender" }),
	).toBeVisible();
	expect(await words(page, "connect-words")).toEqual([
		"battle",
		"ability",
		"able",
		"about",
	]);
});

test("receive refuses a code with a typing error", async ({ page }) => {
	const id = await create(64);
	const wrong = `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
	await page.goto("/");
	await page.locator("#entry-text").fill(group(wrong));
	await expect(page.locator("#feedback")).toHaveText("");
	await page.getByRole("button", { name: "Receive", exact: true }).click();
	await expect(page.locator("#feedback")).toHaveText(
		"The code has a typing error.",
	);
	await expect(page.locator("#entry-text")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	await page.locator("#entry-text").fill(id.toLowerCase());
	await expect(page.locator("#feedback")).toHaveText(`Key ${group(id)}`);
	await page.keyboard.press("Enter");
	await expect(page.locator("#connect-code")).toHaveText(group(id));
});

test("a link opens the receiver and leaves no code in the address", async ({
	page,
}) => {
	const id = await create(64);
	await page.goto(`/#${id}`);
	await expect(page.locator("#connect-code")).toHaveText(group(id));
	expect(new URL(page.url()).hash).toBe("");
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.locator("#home")).toBeVisible();
});

test("Back returns from a screen to the start screen", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.locator("#scan")).toBeVisible();
	await page.goBack();
	await expect(page.locator("#home")).toBeVisible();
	await expect(page.locator("#scan")).toBeHidden();
});

test("Back after a receive does not join the room again", async ({ page }) => {
	const id = await create(64);
	await page.goto("/");
	await page.locator("#entry-text").fill(id);
	await page.keyboard.press("Enter");
	await expect(page.locator("#connect-code")).toHaveText(group(id));
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.locator("#home")).toBeVisible();
	await page.goBack();
	await expect(page.locator("#home")).toBeVisible();
	await expect(page.locator("#connect")).toBeHidden();
	await page.goForward();
	await expect(page.locator("#home")).toBeVisible();
	await expect(page.locator("#connect")).toBeHidden();
});

test("a broken link shows the error on the start screen", async ({ page }) => {
	await page.goto("/#ABC");
	await expect(page.locator("#home")).toBeVisible();
	await expect(page.locator("#feedback")).toHaveText(
		/^The link is broken\. The code has 3 characters/,
	);
	expect(new URL(page.url()).hash).toBe("");
});
