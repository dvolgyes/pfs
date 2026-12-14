import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode } from "../../src/core/qr.ts";

/** A Y4M video of a QR code, black on white, for Chromium's fake camera. */
export async function video(text: string): Promise<string> {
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
	const tag = createHash("sha256").update(text).digest("hex").slice(0, 16);
	const file = join(tmpdir(), `peer-file-send-qr-${process.pid}-${tag}.y4m`);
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

/** Chromium launch flags that show `file` as the camera and allow it without asking. */
export function fake(file: string): { args: string[] } {
	return {
		args: [
			"--use-fake-ui-for-media-stream",
			"--use-fake-device-for-media-stream",
			`--use-file-for-fake-video-capture=${file}`,
		],
	};
}
