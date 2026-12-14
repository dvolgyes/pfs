import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { serve } from "../../src/build/serve.ts";
import { test } from "../../src/testing/fixtures.ts";

type Web = typeof import("../../src/build/web.ts");

const html = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="%CSP%">
<script src="theme.js"></script>
<script type="importmap">{}</script>
<script type="module" src="src/main.js"></script>
<svg id="qr"><path/></svg>
`;

const main = `import { draw } from "peer-file-send/web/draw.js";
draw(document.querySelector("#qr"), "https://example.test/#demo");
document.body.dataset.ready = "yes";
`;

test("a page that another app builds in library mode loads the peer-file-send modules under its CSP", async ({
	page,
}) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-library-"));
	const { build } = (await import(
		new URL("../../dist/src/build/web.js", import.meta.url).href
	)) as Web;
	await mkdir(join(dir, "page"));
	await mkdir(join(dir, "out"));
	await writeFile(join(dir, "page/index.html"), html);
	await writeFile(join(dir, "out/main.js"), main);
	await build({
		site: join(dir, "site"),
		page: join(dir, "page"),
		assets: [],
		modules: { src: join(dir, "out") },
		app: "demo-app",
		library: true,
		scanner: false,
	});
	const { server, url } = await serve(join(dir, "site"), 0);
	try {
		await page.addInitScript(() => {
			const seen: string[] = [];
			(window as { violations?: string[] }).violations = seen;
			document.addEventListener("securitypolicyviolation", (event) =>
				seen.push(`${event.violatedDirective} ${event.blockedURI}`),
			);
		});
		await page.goto(url);
		await expect(page.locator("body")).toHaveAttribute("data-ready", "yes");
		await expect(page.locator("#qr path")).toHaveAttribute("d", /^M/);
		await expect(page.locator("#qr")).toHaveAttribute(
			"viewBox",
			/^-4 -4 \d+ \d+$/,
		);
		expect(
			await page.evaluate(
				() => (window as { violations?: string[] }).violations,
			),
		).toEqual([]);
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});
