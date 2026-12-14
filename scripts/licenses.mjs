import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The licence inventory: the project, each direct dependency with its indirect ones, and the code and fonts that are
 * bundled from outside npm. It is read from npm-shrinkwrap.json (the graph) and node_modules (each licence), so it
 * names exactly the versions that the build ships and needs no edit when a package changes. Only `page` and
 * `bundled` are written by hand: they change when the page loads another package or the repository copies in code. Run directly, it writes dist/src/core/licenses.json, which the
 * CLI prints and the page shows; scripts/web.mjs copies the licence texts that the page links to.
 */

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const root = at("../");

/** The npm packages that the page loads; src/build/web.ts puts them into its import map. */
const page = [
	"@noble/secp256k1",
	"@trystero-p2p/core",
	"barcode-detector",
	"mqtt",
];

/** Licences read from the registry, by name@version and integrity, so that a later build works offline. */
const cache = `${root}node_modules/.cache/peer-file-send/licenses.json`;

/** An SPDX licence expression; anything else (for example terminal control characters) stops the build. */
const spdx = /^[A-Za-z0-9.+() -]+$/;

/**
 * The licence of a package that npm did not install here (a package for another platform), from its manifest in
 * the npm registry. The manifest counts only when its integrity is the one in the lockfile.
 */
async function remote(known, name, locked) {
	const key = `${name}@${locked.version}`;
	if (known[key]?.integrity === locked.integrity) return known[key].license;
	const base = (
		process.env.npm_config_registry ?? "https://registry.npmjs.org/"
	).replace(/\/?$/, "/");
	const url = `${base}${name.replace("/", "%2f")}/${locked.version}`;
	const response = await fetch(url, {
		signal: AbortSignal.timeout(20_000),
	}).catch((error) => {
		throw new Error(
			`${key} is not installed, and ${url} failed: ${error.message}`,
		);
	});
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	const manifest = await response.json();
	if (manifest.dist?.integrity !== locked.integrity)
		throw new Error(`${url} has another integrity than npm-shrinkwrap.json`);
	known[key] = { integrity: locked.integrity, license: manifest.license };
	return manifest.license;
}

/** Code and fonts that are copied into this repository; `text` is where the page serves the licence text. */
const bundled = [
	{
		name: "Trystero relay adapters",
		license: "MIT",
		use: ["command line", "page"],
		text: "licenses/trystero.txt",
		from: "src/vendor/trystero/LICENSE",
	},
	{
		name: "QR Code generator library, Project Nayuki",
		license: "MIT",
		use: ["command line", "page"],
	},
	{
		name: "BIP39 English word list, bitcoin/bips",
		license: "MIT",
		use: ["command line", "page"],
	},
	{
		name: "zxing-cpp, compiled into zxing_reader.wasm",
		license: "Apache-2.0",
		use: ["page"],
		text: "licenses/zxing-cpp.txt",
	},
	{
		name: "DM Sans fonts",
		license: "OFL-1.1",
		use: ["page"],
		text: "fonts/OFL.txt",
	},
];

const named = /^(licen[cs]e|copying)(\.(md|txt))?$/i;

/** The package directory that `name` resolves to from `from`, by the Node lookup through nested node_modules. */
function resolve(packages, from, name) {
	for (let base = from; ; ) {
		const path = `${base ? `${base}/` : ""}node_modules/${name}`;
		if (packages[path]) return path;
		if (!base) return undefined;
		const cut = base.lastIndexOf("/node_modules/");
		base = cut < 0 ? "" : base.slice(0, cut);
	}
}

async function describe(packages, known, path) {
	const locked = packages[path];
	const name = path.slice(path.lastIndexOf("node_modules/") + 13);
	const read = await readFile(`${root}${path}/package.json`, "utf8").then(
		JSON.parse,
		() => undefined,
	);
	const license = read ? read.license : await remote(known, name, locked);
	if (typeof license !== "string" || !spdx.test(license))
		throw new Error(`${name}@${locked.version} has no SPDX licence`);
	const file = read
		? (await readdir(`${root}${path}`)).find((entry) => named.test(entry))
		: undefined;
	return {
		name,
		version: locked.version,
		license,
		file: file && `${path}/${file}`,
	};
}

/** Every package that `path` needs, directly or through others, in name order. */
function closure(packages, path) {
	const seen = new Set();
	const visit = (from) => {
		const { dependencies = {}, optionalDependencies = {} } = packages[from];
		for (const name of Object.keys({
			...dependencies,
			...optionalDependencies,
		})) {
			const found = resolve(packages, from, name);
			if (found === undefined)
				throw new Error(`${from} needs ${name}, which the lockfile lacks`);
			if (seen.has(found)) continue;
			seen.add(found);
			visit(found);
		}
	};
	visit(path);
	return [...seen];
}

const slug = (part) =>
	`licenses/${part.name.replace(/^@/, "").replaceAll("/", "-")}-${part.version}.txt`;

/**
 * Builds the inventory. `copies` maps each page path of a licence text to its source file; every npm package that
 * the page ships must have a licence file.
 */
export async function inventory() {
	const manifest = JSON.parse(await readFile(`${root}package.json`, "utf8"));
	const { packages } = JSON.parse(
		await readFile(`${root}npm-shrinkwrap.json`, "utf8"),
	);
	const legal = await readFile(`${root}LICENSE`, "utf8");
	const copyright = /^Copyright .+$/m.exec(legal)?.[0];
	if (copyright === undefined) throw new Error("LICENSE has no copyright line");
	const known = await readFile(cache, "utf8").then(JSON.parse, () => ({}));
	const cli = Object.keys(manifest.dependencies);
	const copies = { "licenses/peer-file-send.txt": `${root}LICENSE` };
	const shipped = (part, use) => {
		if (!use.includes("page")) return part;
		if (part.file === undefined)
			throw new Error(`${part.name}@${part.version} has no licence file`);
		copies[slug(part)] = `${root}${part.file}`;
		return { ...part, text: slug(part) };
	};
	const strip = ({ file, ...part }) => part;
	const direct = [];
	for (const name of [...new Set([...cli, ...page])].sort()) {
		const path = `node_modules/${name}`;
		if (!packages[path]) throw new Error(`The lockfile lacks ${name}`);
		const use = [
			...(cli.includes(name) ? ["command line"] : []),
			...(page.includes(name) ? ["page"] : []),
		];
		const indirect = [];
		for (const found of closure(packages, path))
			indirect.push(
				strip(shipped(await describe(packages, known, found), use)),
			);
		indirect.sort((a, b) => a.name.localeCompare(b.name));
		direct.push({
			...strip(shipped(await describe(packages, known, path), use)),
			use,
			indirect,
		});
	}
	await mkdir(dirname(cache), { recursive: true });
	await writeFile(cache, `${JSON.stringify(known, null, "\t")}\n`);
	for (const part of bundled)
		if (part.from) copies[part.text] = `${root}${part.from}`;
	return {
		notice: {
			project: {
				name: manifest.name,
				version: manifest.version,
				license: manifest.license,
				copyright,
				text: "licenses/peer-file-send.txt",
			},
			direct,
			bundled: bundled.map(({ from, ...part }) => part),
		},
		copies,
	};
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const { notice } = await inventory();
	await writeFile(
		`${root}dist/src/core/licenses.json`,
		`${JSON.stringify(notice, null, "\t")}\n`,
	);
}
