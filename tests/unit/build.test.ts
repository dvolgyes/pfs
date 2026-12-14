import assert from "node:assert/strict";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { build, type Options } from "../../src/build/web.ts";

const html = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="%CSP%">
<script src="theme.js"></script>
<script type="importmap">{}</script>
<script type="module" src="src/main.js"></script>
<svg id="qr"><path/></svg>
`;

async function project(t: TestContext, page = html) {
	const dir = await mkdtemp(join(tmpdir(), "pfs-build-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await mkdir(join(dir, "page"));
	await mkdir(join(dir, "out"));
	await writeFile(join(dir, "page/index.html"), page);
	await writeFile(join(dir, "page/style.css"), "body{}");
	await writeFile(
		join(dir, "out/main.js"),
		'import { draw } from "peer-file-send/web/draw.js";\n',
	);
	const options: Options = {
		site: join(dir, "site"),
		page: join(dir, "page"),
		assets: ["style.css"],
		modules: { src: join(dir, "out") },
		app: "demo",
		library: true,
		scanner: false,
		csp: { "frame-src": ["blob:"] },
	};
	return { dir, options };
}

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

test("an app page maps peer-file-send, carries its name, and gets only the CSP sources it asks for", async (t) => {
	const { options } = await project(t);
	await build(options);
	const site = options.site;
	const page = await readFile(join(site, "index.html"), "utf8");
	const map = JSON.parse(
		/<script type="importmap">(.*?)<\/script>/.exec(page)?.[1] ?? "{}",
	) as { imports: Record<string, string> };
	assert.equal(map.imports["peer-file-send/"], "./vendor/peer-file-send/");
	assert.equal(map.imports["barcode-detector/ponyfill"], undefined);
	const policy = /content="([^"]*)"/.exec(page)?.[1] ?? "";
	assert.match(policy, /; frame-src blob:; /);
	assert.doesNotMatch(policy, /wasm-unsafe-eval/);
	assert.ok(await exists(join(site, "vendor/peer-file-send/web/draw.js")));
	assert.ok(await exists(join(site, "vendor/peer-file-send/core/qr.js")));
	assert.ok(!(await exists(join(site, "vendor/zxing_reader.wasm"))));
	assert.ok(!(await exists(join(site, "vendor/peer-file-send/build"))));
	assert.match(
		await readFile(join(site, "theme.js"), "utf8"),
		/localStorage\.getItem\("demo\.theme"\)/,
	);
	const worker = await readFile(join(site, "sw.js"), "utf8");
	assert.match(worker, /const app = "demo";/);
	assert.match(worker, /"vendor\/peer-file-send\/web\/draw\.js"/);
	assert.match(worker, /"src\/main\.js"/);
	assert.match(worker, /"style\.css"/);
});

test("the build refuses CSP directives and sources outside its list, and app names outside a-z, 0-9 and hyphen", async (t) => {
	const { options } = await project(t);
	const wrong: Partial<Options>[] = [
		{ csp: { "script-src": ["'self'"] } as unknown as Options["csp"] },
		{
			csp: {
				"frame-src": ["https://example.com"],
			} as unknown as Options["csp"],
		},
		{ csp: { "img-src": ["'unsafe-inline'"] } as unknown as Options["csp"] },
		{ app: 'demo"; alert(1); "' },
		{ app: "Demo" },
		{ app: "" },
	];
	for (const change of wrong)
		await assert.rejects(build({ ...options, ...change }), Error);
	assert.ok(!(await exists(options.site)));
});

test("the build stops when index.html keeps a placeholder or lacks one", async (t) => {
	const kept = await project(
		t,
		html.replace("<svg", "<title>%TITLE%</title><svg"),
	);
	await assert.rejects(
		build(kept.options),
		/index\.html keeps the placeholder %TITLE%/,
	);
	const lacking = await project(
		t,
		html.replace('<script type="importmap">{}</script>', ""),
	);
	await assert.rejects(
		build(lacking.options),
		/index\.html lacks the CSP or the import map placeholder/,
	);
});
