import { expect } from "@playwright/test";
import { fake, video } from "./camera.ts";
import { offline as test } from "./peers.ts";

const camera = await video("https://example.com/#not-a-key");

test.skip(
	({ browserName }) => browserName !== "chromium",
	"only Chromium takes a fake video file",
);

test.use({ launchOptions: fake(camera) });

test("scan names a QR code without a link and keeps looking; Back stops the camera", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.locator("#scan-status")).toHaveText(
		"This QR code holds no peer-file-send link. Point the camera at the sender's code.",
		{ timeout: 15_000 },
	);
	await expect(page.locator("#scan")).toBeVisible();
	const live = () =>
		page.evaluate(() => {
			const stream = (document.getElementById("video") as HTMLVideoElement)
				.srcObject as MediaStream | null;
			return stream?.getTracks().some((track) => track.readyState === "live");
		});
	expect(await live()).toBe(true);
	await page.goBack();
	await expect(page.locator("#home")).toBeVisible();
	expect(await live()).toBeUndefined();
});
