import { expect } from "@playwright/test";
import { offline as test } from "./peers.ts";

test("scan tells when the camera is refused", async ({ page }) => {
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = () =>
			Promise.reject(new DOMException("refused", "NotAllowedError"));
	});
	await page.goto("/");
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.locator("#scan-status")).toHaveText(
		"The camera is not available, or access to it was refused. Enter the key instead.",
	);
});

test("scan tells when the browser gives no camera access", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "mediaDevices", { value: undefined });
	});
	await page.goto("/");
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.locator("#scan-status")).toHaveText(
		"This browser gives no camera access here. Enter the key instead.",
	);
});
