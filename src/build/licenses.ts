/**
 * The licence inventory: the project, each direct dependency with its indirect ones, and the code and fonts that are
 * bundled from outside npm. It is read from the lock file (the graph) and node_modules (each licence), so it names
 * exactly the versions that the build ships and needs no edit when a package changes. Only `page` and `bundled` are
 * written by hand: they change when the page loads another package or the repository copies in code.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Bundled, Direct, Notice, Part } from "../core/notice.ts";

/** Code or fonts copied into the project; `text` is where the page serves the licence text, `from` its source file. */
export type Copied = Bundled & { readonly from?: string };

export type Options = {
	/** The project folder: package.json, LICENSE with a copyright line, the lock file and node_modules. */
	readonly root: string;
	/** The lock file name, such as npm-shrinkwrap.json or package-lock.json. */
	readonly lock: string;
	/** The npm packages that the page loads. */
	readonly page: readonly string[];
	readonly bundled: readonly Copied[];
};

export type Inventory = {
	readonly notice: Notice;
	/** The page path of each licence text, to its source file. */
	readonly copies: Readonly<Record<string, string>>;
};

type Locked = {
	readonly version: string;
	readonly integrity?: string;
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly optionalDependencies?: Readonly<Record<string, string>>;
};
type Packages = Readonly<Record<string, Locked>>;
type Known = Record<string, { integrity?: string; license: unknown }>;
type Found = Part & { readonly file?: string };

/** An SPDX licence expression; anything else (for example terminal control characters) stops the build. */
const spdx = /^[A-Za-z0-9.+() -]+$/;
const named = /^(licen[cs]e|copying)(\.(md|txt))?$/i;

const slug = (name: string) => name.replace(/^@/, "").replaceAll("/", "-");

/**
 * The licence of a package that npm did not install here (a package for another platform), from its manifest in
 * the npm registry. The manifest counts only when its integrity is the one in the lock file.
 */
async function remote(
	known: Known,
	name: string,
	locked: Locked,
	lock: string,
): Promise<unknown> {
	const key = `${name}@${locked.version}`;
	const cached = known[key];
	if (cached !== undefined && cached.integrity === locked.integrity)
		return cached.license;
	const base = (
		process.env.npm_config_registry ?? "https://registry.npmjs.org/"
	).replace(/\/?$/, "/");
	const url = `${base}${name.replace("/", "%2f")}/${locked.version}`;
	const response = await fetch(url, {
		signal: AbortSignal.timeout(20_000),
	}).catch((error: Error) => {
		throw new Error(
			`${key} is not installed, and ${url} failed: ${error.message}`,
		);
	});
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	const manifest = (await response.json()) as {
		dist?: { integrity?: string };
		license?: unknown;
	};
	if (manifest.dist?.integrity !== locked.integrity)
		throw new Error(`${url} has another integrity than ${lock}`);
	known[key] = { integrity: locked.integrity, license: manifest.license };
	return manifest.license;
}

/** The package directory that `name` resolves to from `from`, by the Node lookup through nested node_modules. */
function resolve(
	packages: Packages,
	from: string,
	name: string,
): string | undefined {
	for (let base = from; ; ) {
		const path = `${base ? `${base}/` : ""}node_modules/${name}`;
		if (packages[path]) return path;
		if (!base) return undefined;
		const cut = base.lastIndexOf("/node_modules/");
		base = cut < 0 ? "" : base.slice(0, cut);
	}
}

/** Every package that `path` needs, directly or through others. */
function closure(packages: Packages, path: string): string[] {
	const seen = new Set<string>();
	const visit = (from: string) => {
		const { dependencies = {}, optionalDependencies = {} } =
			packages[from] ?? {};
		for (const name of Object.keys({
			...dependencies,
			...optionalDependencies,
		})) {
			const found = resolve(packages, from, name);
			if (found === undefined)
				throw new Error(`${from} needs ${name}, which the lock file lacks`);
			if (seen.has(found)) continue;
			seen.add(found);
			visit(found);
		}
	};
	visit(path);
	return [...seen];
}

/**
 * Builds the inventory. Every npm package that the page ships, directly or indirectly, must have a licence file;
 * the page gets a copy of each.
 */
export async function inventory({
	root,
	lock,
	page,
	bundled,
}: Options): Promise<Inventory> {
	const manifest = JSON.parse(
		await readFile(join(root, "package.json"), "utf8"),
	) as {
		name: string;
		version: string;
		license: string;
		dependencies?: Record<string, string>;
	};
	const { packages } = JSON.parse(await readFile(join(root, lock), "utf8")) as {
		packages: Packages;
	};
	const legal = await readFile(join(root, "LICENSE"), "utf8");
	const copyright = /^Copyright .+$/m.exec(legal)?.[0];
	if (copyright === undefined) throw new Error("LICENSE has no copyright line");
	const cache = join(
		root,
		"node_modules/.cache",
		manifest.name,
		"licenses.json",
	);
	const known = (await readFile(cache, "utf8").then(
		JSON.parse,
		() => ({}),
	)) as Known;
	const own = `licenses/${slug(manifest.name)}.txt`;
	const copies: Record<string, string> = { [own]: join(root, "LICENSE") };

	const describe = async (path: string): Promise<Found> => {
		const locked = packages[path];
		if (locked === undefined) throw new Error(`The lock file lacks ${path}`);
		const name = path.slice(path.lastIndexOf("node_modules/") + 13);
		const read = (await readFile(join(root, path, "package.json"), "utf8").then(
			JSON.parse,
			() => undefined,
		)) as { license?: unknown } | undefined;
		const license = read
			? read.license
			: await remote(known, name, locked, lock);
		if (typeof license !== "string" || !spdx.test(license))
			throw new Error(`${name}@${locked.version} has no SPDX licence`);
		const file = read
			? (await readdir(join(root, path))).find((entry) => named.test(entry))
			: undefined;
		return {
			name,
			version: locked.version,
			license,
			...(file !== undefined && { file: `${path}/${file}` }),
		};
	};
	const shipped = (part: Found, use: readonly string[]): Part => {
		const { file, ...rest } = part;
		if (!use.includes("page")) return rest;
		if (file === undefined)
			throw new Error(`${part.name}@${part.version} has no licence file`);
		const text = `licenses/${slug(part.name)}-${part.version}.txt`;
		copies[text] = join(root, file);
		return { ...rest, text };
	};

	const cli = Object.keys(manifest.dependencies ?? {});
	const direct: Direct[] = [];
	for (const name of [...new Set([...cli, ...page])].sort()) {
		const path = `node_modules/${name}`;
		if (!packages[path]) throw new Error(`The lock file lacks ${name}`);
		const use = [
			...(cli.includes(name) ? ["command line"] : []),
			...(page.includes(name) ? ["page"] : []),
		];
		const indirect: Part[] = [];
		for (const found of closure(packages, path))
			indirect.push(shipped(await describe(found), use));
		indirect.sort((a, b) => a.name.localeCompare(b.name));
		direct.push({ ...shipped(await describe(path), use), use, indirect });
	}
	await mkdir(dirname(cache), { recursive: true });
	await writeFile(cache, `${JSON.stringify(known, null, "\t")}\n`);
	for (const part of bundled)
		if (part.from !== undefined && part.text !== undefined)
			copies[part.text] = join(root, part.from);
	return {
		notice: {
			project: {
				name: manifest.name,
				version: manifest.version,
				license: manifest.license,
				copyright,
				text: own,
			},
			direct,
			bundled: bundled.map(({ from: _, ...part }) => part),
		},
		copies,
	};
}
