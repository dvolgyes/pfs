import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { create, group, link } from "../../src/core/id.ts";
import { encode } from "../../src/core/qr.ts";
import { origin } from "./origin.ts";
import { offline as test } from "./peers.ts";

/** A Y4M video of a QR code, black on white, for Chromium's fake camera. */
async function video(text: string): Promise<string> {
	const code = encode(text);
	const [width, height, scale] = [640, 480, 8];
	const side = (code.size + 8) * scale;
	const left = (width - side) / 2 + 4 * scale;
	const top = (height - side) / 2 + 4 * scale;
	const luma = new Uint8Array(width * height).fill(235);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			if (
				code.getModule(
					Math.floor((x - left) / scale),
					Math.floor((y - top) / scale),
				)
			)
				luma[y * width + x] = 16;
	const chroma = new Uint8Array((width * height) / 2).fill(128);
	const frame = Buffer.concat([Buffer.from("FRAME\n"), luma, chroma]);
	const file = join(tmpdir(), `peer-file-send-qr-${process.pid}.y4m`);
	await writeFile(
		file,
		Buffer.concat([
			Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`),
			frame,
			frame,
		]),
	);
	return file;
}

const id = await create(128);
const camera = await video(link(origin, id));

test.skip(
	({ browserName }) => browserName !== "chromium",
	"only Chromium takes a fake video file",
);

test.use({
	launchOptions: {
		args: [
			"--use-fake-ui-for-media-stream",
			"--use-fake-device-for-media-stream",
			`--use-file-for-fake-video-capture=${camera}`,
		],
	},
});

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
