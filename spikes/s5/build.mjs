import { createHash } from "node:crypto";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * Spike S5: assemble a static site without a bundler. Vendored ESM builds sit under `vendor/`, the page resolves
 * bare specifiers through an inline import map, and each HTML variant carries its own CSP.
 * Run after `spikes/s0/prepare.sh`. Returns the names of the variants.
 */

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const site = path("./site/");
const modules = path("../../node_modules/");

const maps = {
	stock: { mqtt: "./vendor/mqtt.js" },
	native: { mqtt: "./app/mqtt-native.mjs" },
};

const policies = {
	strict: (hash) =>
		`default-src 'none'; script-src 'self' 'sha256-${hash}'; connect-src ws://127.0.0.1:*`,
	worker: (hash) =>
		`default-src 'none'; script-src 'self' 'sha256-${hash}'; worker-src blob:; connect-src ws://127.0.0.1:*`,
	nohash: () =>
		"default-src 'none'; script-src 'self'; connect-src ws://127.0.0.1:*",
};

export const variants = {
	strict: ["strict", "stock"],
	worker: ["worker", "stock"],
	native: ["strict", "native"],
	nohash: ["nohash", "stock"],
};

function html(policy, mqtt) {
	const map = JSON.stringify({
		imports: {
			"@trystero-p2p/core": "./vendor/core/index.mjs",
			"@noble/secp256k1": "./vendor/noble-secp256k1.js",
			...maps[mqtt],
		},
	});
	const hash = createHash("sha256").update(map).digest("base64");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policies[policy](hash)}">
<title>S5</title>
<script src="app/violations.js"></script>
<script type="importmap">${map}</script>
<script>window.inlineRan = true;</script>
<script type="module" src="app/main.mjs"></script>
</head>
<body><p id="status">loading</p></body>
</html>
`;
}

export async function build() {
	await rm(site, { recursive: true, force: true });
	await mkdir(`${site}vendor`, { recursive: true });
	await cp(`${modules}@trystero-p2p/core/dist`, `${site}vendor/core`, {
		recursive: true,
		filter: (source) => !source.endsWith(".d.mts"),
	});
	await cp(
		`${modules}@noble/secp256k1/index.js`,
		`${site}vendor/noble-secp256k1.js`,
	);
	await cp(`${modules}mqtt/dist/mqtt.esm.js`, `${site}vendor/mqtt.js`);
	await cp(path("./app"), `${site}app`, { recursive: true });
	await cp(path("../s0/adapters"), `${site}app/adapters`, { recursive: true });
	await cp(path("../s0/shim.mjs"), `${site}app/shim.mjs`);
	for (const [name, [policy, mqtt]] of Object.entries(variants))
		await writeFile(`${site}${name}.html`, html(policy, mqtt));
	return site;
}
