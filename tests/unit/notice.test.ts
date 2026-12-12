import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { text } from "../../src/cli/license.ts";
import { notice } from "../../src/core/notice.ts";

const sample = {
	project: {
		name: "peer-file-send",
		version: "1.2.3",
		license: "MIT",
		copyright: "Copyright (c) 2026 David Völgyes",
		text: "licenses/peer-file-send.txt",
	},
	direct: [
		{
			name: "mqtt",
			version: "5.17.0",
			license: "MIT",
			text: "licenses/mqtt-5.17.0.txt",
			use: ["command line", "page"],
			indirect: [
				{ name: "ieee754", version: "1.2.1", license: "BSD-3-Clause" },
				{ name: "tslib", version: "2.9.1", license: "0BSD" },
			],
		},
		{
			name: "werift",
			version: "0.29.3",
			license: "MIT",
			use: ["command line"],
			indirect: [],
		},
	],
	bundled: [{ name: "DM Sans fonts", license: "OFL-1.1", use: ["page"] }],
};

test("notice accepts the inventory format", () => {
	assert.deepEqual(notice(structuredClone(sample)), sample);
});

test("notice refuses data in another format", () => {
	const broken = [
		null,
		"text",
		{ ...sample, project: undefined },
		{ ...sample, direct: {} },
		{ ...sample, direct: [{ ...sample.direct[1], license: 3 }] },
		{ ...sample, direct: [{ ...sample.direct[1], indirect: [{}] }] },
		{ ...sample, direct: [{ ...sample.direct[1], use: "page" }] },
		{ ...sample, bundled: [{ name: "x", license: "MIT", use: [1] }] },
		{ ...sample, bundled: [{ name: "x", license: "MIT", use: [], text: 1 }] },
	];
	for (const data of broken) assert.equal(notice(data), undefined);
});

test("the text names the project, each direct dependency with its indirect ones indented, and the bundled parts", () => {
	assert.equal(
		text(sample),
		[
			"peer-file-send 1.2.3, MIT",
			"Copyright (c) 2026 David Völgyes",
			"",
			"Dependencies (indirect ones are indented):",
			"mqtt 5.17.0, MIT, command line and page",
			"  ieee754 1.2.1, BSD-3-Clause",
			"  tslib 2.9.1, 0BSD",
			"werift 0.29.3, MIT, command line",
			"",
			"Bundled code and fonts:",
			"DM Sans fonts, OFL-1.1, page",
			"",
		].join("\n"),
	);
});

test("the built inventory names every runtime package of the lockfile, and only locked packages", async () => {
	const built = notice(
		JSON.parse(
			await readFile(
				new URL("../../src/core/licenses.json", import.meta.url),
				"utf8",
			),
		),
	);
	assert.ok(built);
	const listed = new Set(
		built.direct.flatMap((part) =>
			[part, ...part.indirect].map((one) => `${one.name}@${one.version}`),
		),
	);
	const lock = JSON.parse(
		await readFile(
			new URL("../../../npm-shrinkwrap.json", import.meta.url),
			"utf8",
		),
	) as {
		packages: Record<string, { version: string; dev?: boolean }>;
	};
	const named = (path: string, version: string) =>
		`${path.slice(path.lastIndexOf("node_modules/") + 13)}@${version}`;
	const entries = Object.entries(lock.packages).filter(([path]) => path !== "");
	const locked = new Set(
		entries.map(([path, entry]) => named(path, entry.version)),
	);
	const runtime = entries
		.filter(([, entry]) => !entry.dev)
		.map(([path, entry]) => named(path, entry.version));
	assert.deepEqual(
		runtime.filter((name) => !listed.has(name)),
		[],
	);
	assert.deepEqual(
		[...listed].filter((name) => !locked.has(name)),
		[],
	);
	assert.ok(
		listed.has(
			`barcode-detector@${lock.packages["node_modules/barcode-detector"]?.version}`,
		),
	);
	assert.equal(built.project.copyright, "Copyright (c) 2026 David Völgyes");
	for (const part of built.direct)
		for (const one of [part, ...part.indirect])
			assert.match(one.license, /^[A-Za-z0-9.+() -]+$/, one.name);
});
