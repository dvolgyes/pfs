import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * Assembles the static page in dist/web from the tsc output, without a bundler (ADR 0004).
 * Vendored ESM sits under vendor/, the page resolves bare specifiers through an inline import map, and the CSP allows
 * that map by its SHA-256. The scanner's wasm file must match the hash that its JavaScript was built for.
 */

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const site = at("../dist/web/");
const built = at("../dist/src/");
const modules = at("../node_modules/");
const scanner = `${modules}barcode-detector/dist/es/`;
const wasm = `${modules}zxing-wasm/dist/reader/zxing_reader.wasm`;

const map = JSON.stringify({
	imports: {
		"barcode-detector/ponyfill": "./vendor/barcode-detector/ponyfill.js",
	},
});

const sha256 = (data, encoding) =>
	createHash("sha256").update(data).digest(encoding);

const policy = [
	"default-src 'none'",
	`script-src 'self' 'sha256-${sha256(map, "base64")}' 'wasm-unsafe-eval'`,
	"style-src 'self'",
	"img-src 'self'",
	"connect-src 'self'",
	"media-src 'self'",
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
for (const part of ["core", "vendor", "web"])
	await cp(`${built}${part}`, `${site}src/${part}`, {
		recursive: true,
		...js,
	});
for (const file of ["ponyfill.js", "zxing-exported.js"])
	await cp(`${scanner}${file}`, `${site}vendor/barcode-detector/${file}`);
await cp(wasm, `${site}vendor/zxing_reader.wasm`);
for (const file of ["style.css", "theme.js", "icon.svg"])
	await cp(at(`../src/web/${file}`), `${site}${file}`);
const page = (await readFile(at("../src/web/index.html"), "utf8"))
	.replace('content="%CSP%"', `content="${policy}"`)
	.replace(
		'<script type="importmap">{}</script>',
		`<script type="importmap">${map}</script>`,
	);
if (!page.includes(policy) || !page.includes(map))
	throw new Error("index.html lacks the CSP or the import map placeholder");
await writeFile(`${site}index.html`, page);
process.stderr.write(`built ${site}\n`);
