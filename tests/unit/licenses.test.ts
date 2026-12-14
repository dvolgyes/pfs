import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { inventory, type Options } from "../../src/build/licenses.ts";

type Package = {
	license: string;
	file?: string;
	dependencies?: Record<string, string>;
};

/** A project "demo-app" with a lock file and the installed packages in `packages`, by lock file path. */
async function project(t: TestContext, packages: Record<string, Package>) {
	const root = await mkdtemp(join(tmpdir(), "pfs-licenses-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await writeFile(
		join(root, "package.json"),
		JSON.stringify({
			name: "demo-app",
			version: "1.2.3",
			license: "MIT",
			dependencies: { cli: "1.0.0" },
		}),
	);
	await writeFile(join(root, "LICENSE"), "MIT\n\nCopyright 2026 Someone\n");
	await mkdir(join(root, "vendor"));
	await writeFile(join(root, "vendor/LICENSE"), "vendored");
	const locked: Record<string, object> = { "": {} };
	for (const [path, { license, file, dependencies }] of Object.entries(
		packages,
	)) {
		await mkdir(join(root, path), { recursive: true });
		await writeFile(
			join(root, path, "package.json"),
			JSON.stringify({ license }),
		);
		if (file) await writeFile(join(root, path, file), `${path} licence`);
		locked[path] = { version: "1.0.0", dependencies };
	}
	await writeFile(
		join(root, "package-lock.json"),
		JSON.stringify({ packages: locked }),
	);
	const options: Options = {
		root,
		lock: "package-lock.json",
		page: ["@scope/page"],
		bundled: [
			{
				name: "Vendored code",
				license: "MIT",
				use: ["page"],
				text: "licenses/vendored.txt",
				from: "vendor/LICENSE",
			},
		],
	};
	return options;
}

const healthy: Record<string, Package> = {
	"node_modules/cli": { license: "ISC", file: "LICENSE" },
	"node_modules/@scope/page": {
		license: "MIT",
		file: "LICENSE.md",
		dependencies: { shared: "1.0.0" },
	},
	"node_modules/@scope/page/node_modules/shared": {
		license: "Apache-2.0",
		file: "COPYING",
		dependencies: { leaf: "1.0.0" },
	},
	"node_modules/@scope/page/node_modules/leaf": {
		license: "0BSD",
		file: "LICENSE",
	},
	"node_modules/leaf": { license: "BSD-3-Clause" },
	"node_modules/shared": { license: "BSD-3-Clause" },
};

test("the inventory lists the project, the page and CLI packages with their nested dependencies, and the bundled code", async (t) => {
	const options = await project(t, healthy);
	const { notice, copies } = await inventory(options);
	assert.deepEqual(notice.project, {
		name: "demo-app",
		version: "1.2.3",
		license: "MIT",
		copyright: "Copyright 2026 Someone",
		text: "licenses/demo-app.txt",
	});
	assert.deepEqual(notice.direct, [
		{
			name: "@scope/page",
			version: "1.0.0",
			license: "MIT",
			text: "licenses/scope-page-1.0.0.txt",
			use: ["page"],
			indirect: [
				{
					name: "leaf",
					version: "1.0.0",
					license: "0BSD",
					text: "licenses/leaf-1.0.0.txt",
				},
				{
					name: "shared",
					version: "1.0.0",
					license: "Apache-2.0",
					text: "licenses/shared-1.0.0.txt",
				},
			],
		},
		{
			name: "cli",
			version: "1.0.0",
			license: "ISC",
			use: ["command line"],
			indirect: [],
		},
	]);
	assert.deepEqual(notice.bundled, [
		{
			name: "Vendored code",
			license: "MIT",
			use: ["page"],
			text: "licenses/vendored.txt",
		},
	]);
	const root = options.root;
	assert.deepEqual(copies, {
		"licenses/demo-app.txt": join(root, "LICENSE"),
		"licenses/leaf-1.0.0.txt": join(
			root,
			"node_modules/@scope/page/node_modules/leaf/LICENSE",
		),
		"licenses/scope-page-1.0.0.txt": join(
			root,
			"node_modules/@scope/page/LICENSE.md",
		),
		"licenses/shared-1.0.0.txt": join(
			root,
			"node_modules/@scope/page/node_modules/shared/COPYING",
		),
		"licenses/vendored.txt": join(root, "vendor/LICENSE"),
	});
});

test("the inventory stops at a page package without a licence file, a licence that is not SPDX, and a package the lock file lacks", async (t) => {
	const bare = await project(t, {
		...healthy,
		"node_modules/@scope/page/node_modules/shared": {
			license: "MIT",
			dependencies: { leaf: "1.0.0" },
		},
	});
	await assert.rejects(inventory(bare), /shared@1\.0\.0 has no licence file/);
	const odd = await project(t, {
		...healthy,
		"node_modules/cli": { license: "MIT\u001b[2J", file: "LICENSE" },
	});
	await assert.rejects(inventory(odd), /cli@1\.0\.0 has no SPDX licence/);
	const missing = await project(t, healthy);
	await assert.rejects(
		inventory({ ...missing, page: ["absent"] }),
		/The lock file lacks absent/,
	);
});
