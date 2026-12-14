import { expect } from "@playwright/test";
import { create, group, link } from "../../src/core/id.ts";
import { fake, video } from "./camera.ts";
import { origin } from "./origin.ts";
import { offline as test } from "./peers.ts";

const id = await create(128);
const camera = await video(link(origin, id));

test.skip(
	({ browserName }) => browserName !== "chromium",
	"only Chromium takes a fake video file",
);

test.use({ launchOptions: fake(camera) });

test("scan reads the QR code from the camera and opens the receiver", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Scan QR" }).click();
	await expect(page.locator("#connect-code")).toHaveText(group(id), {
		timeout: 15_000,
	});
	expect(
		await page.evaluate(
			() =>
				(document.getElementById("video") as HTMLVideoElement).srcObject ===
				null,
		),
	).toBe(true);
});
