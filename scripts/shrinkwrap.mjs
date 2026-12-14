/**
 * Rewrites a shrinkwrap to its runtime tree: npm installs every entry of a published shrinkwrap, the dev entries too.
 * The release runs it on npm-shrinkwrap.json just before `npm publish`; the repository keeps the full file.
 *
 * Usage: node scripts/shrinkwrap.mjs [FILE]
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The shrinkwrap without dev entries and without the root's dev dependency list. */
export function runtime(wrap) {
	const packages = Object.fromEntries(
		Object.entries(wrap.packages).filter(([, entry]) => !entry.dev),
	);
	const { devDependencies: _, ...root } = packages[""];
	return { ...wrap, packages: { ...packages, "": root } };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const file =
		process.argv[2] ??
		fileURLToPath(new URL("../npm-shrinkwrap.json", import.meta.url));
	const wrap = JSON.parse(await readFile(file, "utf8"));
	await writeFile(file, `${JSON.stringify(runtime(wrap), null, "\t")}\n`);
}
