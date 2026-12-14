import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defaults } from "../dist/src/p2p/config.js";
import { inventory } from "./licenses.mjs";

/**
 * Assembles the static page in dist/web from the tsc output, without a bundler (ADR 0004).
 * Vendored ESM sits under vendor/, the page resolves bare specifiers through an inline import map, and the CSP allows
 * that map by its SHA-256. The scanner's wasm file must match the hash that its JavaScript was built for.
 * The service worker gets the list of the files that the page loads, and a hash of them as its cache version.
 * licenses/ gets the licence texts that the inventory (scripts/licenses.mjs) names: the project, the vendored Trystero
 * adapters and each npm package that the page ships, directly or indirectly. It also gets the Apache-2.0 texts of the
 * zxing-cpp code in the wasm file, kept in src/web/licenses because no package has them. The QR encoder and the word
 * list keep their notices in their files, and the fonts have fonts/OFL.txt.
 */

const app = "peer-file-send";
const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const site = at("../dist/web/");
const built = at("../dist/src/");
const modules = at("../node_modules/");
const scanner = `${modules}barcode-detector/dist/es/`;
const wasm = `${modules}zxing-wasm/dist/reader/zxing_reader.wasm`;

const map = JSON.stringify({
	imports: {
		"barcode-detector/ponyfill": "./vendor/barcode-detector/ponyfill.js",
		"@trystero-p2p/core": "./vendor/trystero-core/index.mjs",
		"@noble/secp256k1": "./vendor/noble-secp256k1.js",
		mqtt: "./vendor/mqtt.js",
	},
});

const relays = Object.values(defaults).flat().join(" ");

const sha256 = (data, encoding) =>
	createHash("sha256").update(data).digest(encoding);

const policy = [
	"default-src 'none'",
	`script-src 'self' 'sha256-${sha256(map, "base64")}' 'wasm-unsafe-eval'`,
	"style-src 'self'",
	"font-src 'self'",
	"img-src 'self'",
	`connect-src 'self' ${relays}`,
	"media-src 'self'",
	"manifest-src 'self'",
	"worker-src 'self'",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ");

const script = await readFile(`${scanner}zxing-exported.js`, "utf8");
const expected = /"([0-9a-f]{64})"/.exec(script)?.[1];
const actual = sha256(await readFile(wasm), "hex");
if (expected !== actual)
	throw new Error(
		`zxing_reader.wasm has SHA-256 ${actual}, but barcode-detector expects ${expected}`,
	);

await rm(site, { recursive: true, force: true });
await mkdir(`${site}vendor/barcode-detector`, { recursive: true });
const js = { filter: (source) => !/\.(d\.ts|map)$/.test(source) };
for (const part of ["core", "p2p", "vendor", "web"])
	await cp(`${built}${part}`, `${site}src/${part}`, {
		recursive: true,
		...js,
	});
for (const file of ["ponyfill.js", "zxing-exported.js"])
	await cp(`${scanner}${file}`, `${site}vendor/barcode-detector/${file}`);
await cp(wasm, `${site}vendor/zxing_reader.wasm`);
await cp(`${modules}@trystero-p2p/core/dist`, `${site}vendor/trystero-core`, {
	recursive: true,
	filter: (source) => !source.endsWith(".d.mts"),
});
await cp(
	`${modules}@noble/secp256k1/index.js`,
	`${site}vendor/noble-secp256k1.js`,
);
await cp(`${modules}mqtt/dist/mqtt.esm.js`, `${site}vendor/mqtt.js`);
for (const file of [
	"style.css",
	"icon.svg",
	"fonts",
	"icons",
	"licenses",
	"manifest.webmanifest",
])
	await cp(at(`../src/web/${file}`), `${site}${file}`, { recursive: true });
const left = (name, text) => {
	const found = /%[A-Z]+%/.exec(text);
	if (found !== null)
		throw new Error(`${name} keeps the placeholder ${found[0]}`);
	return text;
};
const theme = await readFile(at("../src/web/theme.js"), "utf8");
await writeFile(
	`${site}theme.js`,
	left("theme.js", theme.replaceAll("%APP%", app)),
);
for (const [path, source] of Object.entries((await inventory()).copies))
	await cp(source, `${site}${path}`);
const page = (await readFile(at("../src/web/index.html"), "utf8"))
	.replace('content="%CSP%"', `content="${policy}"`)
	.replace(
		'<script type="importmap">{}</script>',
		`<script type="importmap">${map}</script>`,
	);
if (!page.includes(policy) || !page.includes(map))
	throw new Error("index.html lacks the CSP or the import map placeholder");
await writeFile(`${site}index.html`, left("index.html", page));

const loaded = /\.(html|js|mjs|css|ttf|wasm|webmanifest|json)$/;
const files = (await readdir(site, { recursive: true, withFileTypes: true }))
	.filter((entry) => entry.isFile())
	.map((entry) =>
		relative(site, join(entry.parentPath, entry.name)).replaceAll(sep, "/"),
	)
	.filter((file) => loaded.test(file))
	.sort();
const hash = createHash("sha256");
for (const file of files)
	hash.update(`${file}\0`).update(await readFile(`${site}${file}`));
const worker = (await readFile(at("../src/web/sw.js"), "utf8"))
	.replace(
		'["%FILES%"]',
		JSON.stringify(files.map((file) => (file === "index.html" ? "./" : file))),
	)
	.replace("%VERSION%", hash.digest("hex").slice(0, 16))
	.replace("%APP%", app);
if (worker.includes("%FILES%"))
	throw new Error("sw.js lacks the file list placeholder");
await writeFile(`${site}sw.js`, left("sw.js", worker));
process.stderr.write(`built ${site}\n`);
