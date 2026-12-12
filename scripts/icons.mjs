import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import playwright from "@playwright/test";

/**
 * Renders the app icons in src/web/icons from src/web/icon.svg with the Playwright Chromium of the dev tools.
 * Run it after a change of the mark, and commit the PNGs: the page build does not render them.
 * "any" icons have rounded corners; the maskable and Apple icons fill the square, because the system cuts their shape,
 * and keep the mark inside the central safe circle (80 % of the width for maskable icons).
 */

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = at("../src/web/icons/");
const ink = "#10192c";

const mark = (await readFile(at("../src/web/icon.svg"), "utf8")).replace(
	/<title>.*?<\/title>/,
	"",
);

const icons = [
	{ file: "192.png", size: 192, scale: 0.78, radius: 0.22 },
	{ file: "512.png", size: 512, scale: 0.78, radius: 0.22 },
	{ file: "maskable-512.png", size: 512, scale: 0.6, radius: 0 },
	{ file: "apple-180.png", size: 180, scale: 0.7, radius: 0 },
];

await mkdir(out, { recursive: true });
const browser = await playwright.chromium.launch();
try {
	for (const { file, size, scale, radius } of icons) {
		const page = await browser.newPage({
			viewport: { width: size, height: size },
		});
		await page.setContent(
			`<body style="margin:0;background:transparent">
				<div style="width:${size}px;height:${size}px;display:grid;place-items:center;background:${ink};border-radius:${radius * size}px">
					<div style="width:${scale * size}px">${mark}</div>
				</div>
			</body>`,
		);
		await page.screenshot({ path: `${out}${file}`, omitBackground: true });
		await page.close();
	}
} finally {
	await browser.close();
}
process.stderr.write(`rendered ${icons.length} icons in ${out}\n`);
