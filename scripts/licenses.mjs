import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inventory } from "../dist/src/build/licenses.js";

/**
 * The licence inventory of peer-file-send, built with src/build/licenses.ts. Only `page` and `bundled` are written
 * by hand: they change when the page loads another package or the repository copies in code. Run directly, it
 * writes dist/src/core/licenses.json, which the CLI prints and the page shows; scripts/web.mjs copies the licence
 * texts that the page links to.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

export const options = {
	root,
	lock: "npm-shrinkwrap.json",
	page: ["@noble/secp256k1", "@trystero-p2p/core", "barcode-detector", "mqtt"],
	bundled: [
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
	],
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const { notice } = await inventory(options);
	await writeFile(
		`${root}dist/src/core/licenses.json`,
		`${JSON.stringify(notice, null, "\t")}\n`,
	);
}
