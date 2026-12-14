/**
 * Assembles a static page without a bundler (ADR 0004), for peer-file-send and for apps that use its modules.
 * Vendored ESM sits under vendor/, the page resolves bare specifiers through an inline import map, and the CSP allows
 * that map by its SHA-256. The scanner's wasm file must match the hash that its JavaScript was built for.
 * theme.js and the service worker get the app name, and the service worker gets the list of the files that the page
 * loads and a hash of them as its cache version.
 * The page's index.html holds `content="%CSP%"` in its CSP meta, `<script type="importmap">{}</script>`, and loads
 * theme.js as a classic script.
 */

import { createHash } from "node:crypto";
import {
	access,
	cp,
	mkdir,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defaults } from "../p2p/config.ts";

/** The CSP directives that an app may extend, and the sources it may add to them. */
export const extensible = [
	"connect-src",
	"frame-src",
	"img-src",
	"media-src",
	"worker-src",
] as const;
export const sources = ["'self'", "blob:", "data:"] as const;

export type Directive = (typeof extensible)[number];
export type Source = (typeof sources)[number];

export type Options = {
	/** The output folder; the build empties it first. */
	readonly site: string;
	/** The folder of index.html and the assets. */
	readonly page: string;
	/** Files and folders in `page` that the site gets as they are. */
	readonly assets: readonly string[];
	/** The compiled page modules: a folder of the site for each folder of tsc output, without .d.ts and .map files. */
	readonly modules: Readonly<Record<string, string>>;
	/** The name that prefixes the storage keys and the cache names; lower case letters, digits and hyphens. */
	readonly app: string;
	/** Copies the peer-file-send modules to vendor/peer-file-send/ and maps the bare `peer-file-send/` prefix there. */
	readonly library: boolean;
	/** Copies the QR scanner and its wasm file, and lets the CSP compile wasm. */
	readonly scanner: boolean;
	/** Sources that the CSP adds to some directives. */
	readonly csp?: Readonly<Partial<Record<Directive, readonly Source[]>>>;
	/** Licence texts: a site path for each source file. */
	readonly copies?: Readonly<Record<string, string>>;
	/** The relays that the CSP lets the page connect to; by default those of peer-file-send. */
	readonly relays?: readonly string[];
};

const own = fileURLToPath(new URL("../", import.meta.url));
const home = fileURLToPath(new URL("../../../", import.meta.url));
const parts = ["core", "p2p", "vendor", "web"];
const loaded = /\.(html|js|mjs|css|ttf|wasm|webmanifest|json)$/;
const js = { filter: (source: string) => !/\.(d\.ts|map)$/.test(source) };

const sha256 = (data: string | Buffer) => createHash("sha256").update(data);

/** The folder of package `name`, as Node finds it from `from`: in the nearest node_modules folder that has it. */
async function find(name: string, from: string): Promise<string> {
	for (let dir = from; ; dir = dirname(dir)) {
		const found = join(dir, "node_modules", name);
		const there = await access(join(found, "package.json")).then(
			() => true,
			() => false,
		);
		if (there) return `${found}${sep}`;
		if (dirname(dir) === dir)
			throw new Error(`${name} is not installed; the page build needs it`);
	}
}

function check(options: Options): void {
	if (!/^[a-z][a-z0-9-]*$/.test(options.app))
		throw new Error(
			`The app name "${options.app}" is not lower case letters, digits and hyphens`,
		);
	for (const [directive, added] of Object.entries(options.csp ?? {})) {
		if (!extensible.some((known) => known === directive))
			throw new Error(
				`The page build does not extend the CSP directive ${directive}; it extends ${extensible.join(", ")}`,
			);
		for (const source of added ?? [])
			if (!sources.some((known) => known === source))
				throw new Error(
					`The page build does not add the CSP source ${source}; it adds ${sources.join(", ")}`,
				);
	}
}

function left(name: string, text: string): string {
	const found = /%[A-Z]+%/.exec(text);
	if (found !== null)
		throw new Error(`${name} keeps the placeholder ${found[0]}`);
	return text;
}

/** Builds the site; see the module notes for what index.html must hold. */
export async function build(options: Options): Promise<void> {
	check(options);
	const { site, page, app, scanner, library } = options;
	const trystero = await find("@trystero-p2p/core", home);
	const noble = await find("@noble/secp256k1", home);
	const mqtt = await find("mqtt", home);
	const detector = scanner ? await find("barcode-detector", home) : "";
	const zxing = scanner ? await find("zxing-wasm", detector) : "";

	const map = JSON.stringify({
		imports: {
			...(scanner && {
				"barcode-detector/ponyfill": "./vendor/barcode-detector/ponyfill.js",
			}),
			"@trystero-p2p/core": "./vendor/trystero-core/index.mjs",
			"@noble/secp256k1": "./vendor/noble-secp256k1.js",
			mqtt: "./vendor/mqtt.js",
			...(library && { "peer-file-send/": "./vendor/peer-file-send/" }),
		},
	});
	const relays = options.relays ?? Object.values(defaults).flat();
	const extra = (directive: Directive) =>
		(options.csp?.[directive] ?? []).map((source) => ` ${source}`).join("");
	const policy = [
		"default-src 'none'",
		`script-src 'self' 'sha256-${sha256(map).digest("base64")}'${scanner ? " 'wasm-unsafe-eval'" : ""}`,
		"style-src 'self'",
		"font-src 'self'",
		`img-src 'self'${extra("img-src")}`,
		`connect-src 'self' ${relays.join(" ")}${extra("connect-src")}`,
		`media-src 'self'${extra("media-src")}`,
		"manifest-src 'self'",
		`worker-src 'self'${extra("worker-src")}`,
		...(options.csp?.["frame-src"] === undefined
			? []
			: [`frame-src${extra("frame-src")}`]),
		"base-uri 'none'",
		"form-action 'none'",
	].join("; ");

	const wasm = `${zxing}dist/reader/zxing_reader.wasm`;
	if (scanner) {
		const script = await readFile(
			`${detector}dist/es/zxing-exported.js`,
			"utf8",
		);
		const expected = /"([0-9a-f]{64})"/.exec(script)?.[1];
		const actual = sha256(await readFile(wasm)).digest("hex");
		if (expected !== actual)
			throw new Error(
				`zxing_reader.wasm has SHA-256 ${actual}, but barcode-detector expects ${expected}`,
			);
	}

	await rm(site, { recursive: true, force: true });
	await mkdir(join(site, "vendor"), { recursive: true });
	for (const [path, source] of Object.entries(options.modules))
		await cp(source, join(site, path), { recursive: true, ...js });
	if (library)
		for (const part of parts)
			await cp(join(own, part), join(site, "vendor/peer-file-send", part), {
				recursive: true,
				...js,
			});
	if (scanner) {
		for (const file of ["ponyfill.js", "zxing-exported.js"])
			await cp(
				`${detector}dist/es/${file}`,
				join(site, "vendor/barcode-detector", file),
			);
		await cp(wasm, join(site, "vendor/zxing_reader.wasm"));
	}
	await cp(`${trystero}dist`, join(site, "vendor/trystero-core"), {
		recursive: true,
		filter: (source) => !source.endsWith(".d.mts"),
	});
	await cp(`${noble}index.js`, join(site, "vendor/noble-secp256k1.js"));
	await cp(`${mqtt}dist/mqtt.esm.js`, join(site, "vendor/mqtt.js"));
	for (const file of options.assets)
		await cp(join(page, file), join(site, file), { recursive: true });
	const theme = await readFile(join(own, "build/theme.js"), "utf8");
	await writeFile(
		join(site, "theme.js"),
		left("theme.js", theme.replaceAll("%APP%", app)),
	);
	for (const [path, source] of Object.entries(options.copies ?? {}))
		await cp(source, join(site, path));
	const html = (await readFile(join(page, "index.html"), "utf8"))
		.replace('content="%CSP%"', `content="${policy}"`)
		.replace(
			'<script type="importmap">{}</script>',
			`<script type="importmap">${map}</script>`,
		);
	if (!html.includes(policy) || !html.includes(map))
		throw new Error("index.html lacks the CSP or the import map placeholder");
	await writeFile(join(site, "index.html"), left("index.html", html));

	const files = (await readdir(site, { recursive: true, withFileTypes: true }))
		.filter((entry) => entry.isFile())
		.map((entry) =>
			relative(site, join(entry.parentPath, entry.name)).replaceAll(sep, "/"),
		)
		.filter((file) => loaded.test(file))
		.sort();
	const hash = createHash("sha256");
	for (const file of files)
		hash.update(`${file}\0`).update(await readFile(join(site, file)));
	const worker = (await readFile(join(own, "build/sw.js"), "utf8"))
		.replace(
			'["%FILES%"]',
			JSON.stringify(
				files.map((file) => (file === "index.html" ? "./" : file)),
			),
		)
		.replace("%VERSION%", hash.digest("hex").slice(0, 16))
		.replace("%APP%", app);
	if (worker.includes("%FILES%"))
		throw new Error("sw.js lacks the file list placeholder");
	await writeFile(join(site, "sw.js"), left("sw.js", worker));
}
