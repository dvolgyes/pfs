import { fileURLToPath } from "node:url";
import { inventory } from "../dist/src/build/licenses.js";
import { build } from "../dist/src/build/web.js";
import { options } from "./licenses.mjs";

/**
 * Builds the peer-file-send page in dist/web with src/build/web.ts.
 * licenses/ gets the licence texts that the inventory (src/build/licenses.ts) names: the project, the vendored Trystero
 * adapters and each npm package that the page ships, directly or indirectly. It also gets the Apache-2.0 texts of the
 * zxing-cpp code in the wasm file, kept in src/web/licenses because no package has them. The QR encoder and the word
 * list keep their notices in their files, and the fonts have fonts/OFL.txt.
 */

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const site = at("../dist/web/");
const built = at("../dist/src/");

await build({
	site,
	page: at("../src/web/"),
	assets: [
		"style.css",
		"icon.svg",
		"fonts",
		"icons",
		"licenses",
		"manifest.webmanifest",
	],
	modules: Object.fromEntries(
		["core", "p2p", "vendor", "web"].map((part) => [
			`src/${part}`,
			`${built}${part}`,
		]),
	),
	app: "peer-file-send",
	library: false,
	scanner: true,
	copies: (await inventory(options)).copies,
});
process.stderr.write(`built ${site}\n`);
