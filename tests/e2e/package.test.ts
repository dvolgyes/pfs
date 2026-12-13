import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const allowed =
	/^(LICENSE|README\.md|package\.json|npm-shrinkwrap\.json|dist\/src\/(cli|core|p2p|vendor)\/.+)$/;

test("the npm package holds only the CLI and its notices, and the packed CLI runs", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-pack-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const { stdout } = await run(
		"npm",
		["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
		{ cwd: root },
	);
	const [packed] = JSON.parse(stdout) as {
		filename: string;
		files: { path: string }[];
	}[];
	assert.ok(packed);
	const paths = packed.files.map((file) => file.path);
	assert.deepEqual(
		paths.filter((path) => !allowed.test(path)),
		[],
	);
	assert.ok(paths.includes("dist/src/cli/main.js"));
	assert.ok(paths.includes("LICENSE"));
	await run("tar", ["-xzf", join(dir, packed.filename), "-C", dir]);
	await symlink(join(root, "node_modules"), join(dir, "package/node_modules"));
	const help = spawnSync(
		process.execPath,
		[join(dir, "package/dist/src/cli/main.js"), "--help"],
		{ cwd: dir, encoding: "utf8" },
	);
	assert.equal(help.status, 2, help.stderr);
	assert.match(help.stderr, /Usage:\n {2}peer-file-send send FILE/);
	const notice = spawnSync(
		process.execPath,
		[join(dir, "package/dist/src/cli/main.js"), "license"],
		{ cwd: dir, encoding: "utf8" },
	);
	assert.equal(notice.status, 0, notice.stderr);
	assert.match(notice.stdout, /^@trystero-p2p\/core \S+, MIT, /m);
});

test("the npm package pins every dependency, direct and indirect", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-pin-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const { stdout } = await run(
		"npm",
		["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
		{ cwd: root },
	);
	const [packed] = JSON.parse(stdout) as { filename: string }[];
	assert.ok(packed);
	await run("tar", ["-xzf", join(dir, packed.filename), "-C", dir]);
	const read = async (name: string) =>
		JSON.parse(await readFile(join(dir, "package", name), "utf8"));
	const manifest = (await read("package.json")) as {
		version: string;
		dependencies: Record<string, string>;
		publishConfig?: { access?: string };
	};
	assert.equal(
		manifest.publishConfig?.access,
		"public",
		"npm makes provenance for a new package only with access public",
	);
	const loose = Object.entries(manifest.dependencies).filter(
		([, range]) => !/^\d+\.\d+\.\d+$/.test(range),
	);
	assert.deepEqual(loose, []);
	const wrap = (await read("npm-shrinkwrap.json")) as {
		packages: Record<
			string,
			{ version: string; dev?: boolean; integrity?: string; resolved?: string }
		>;
	};
	assert.equal(wrap.packages[""]?.version, manifest.version);
	const runtime = Object.entries(wrap.packages).filter(
		([path, entry]) => path !== "" && !entry.dev,
	);
	assert.ok(
		runtime.some(([path]) => path === "node_modules/@trystero-p2p/core"),
	);
	assert.deepEqual(
		runtime
			.filter(
				([, entry]) =>
					!entry.integrity?.startsWith("sha512-") ||
					!entry.resolved?.startsWith("https://registry.npmjs.org/"),
			)
			.map(([path]) => path),
		[],
	);
});

test("the npm package exports its core and p2p modules and the WebRTC backends with types, and nothing else", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-exports-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const { stdout } = await run(
		"npm",
		["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
		{ cwd: root },
	);
	const [packed] = JSON.parse(stdout) as {
		filename: string;
		files: { path: string }[];
	}[];
	assert.ok(packed);
	const paths = packed.files.map((file) => file.path);
	for (const module of [
		"core/id",
		"core/transfer",
		"p2p/room",
		"p2p/wire",
		"cli/backend",
	]) {
		assert.ok(paths.includes(`dist/src/${module}.js`), module);
		assert.ok(paths.includes(`dist/src/${module}.d.ts`), module);
	}
	await run("tar", ["-xzf", join(dir, packed.filename), "-C", dir]);
	await symlink(join(root, "node_modules"), join(dir, "package/node_modules"));
	const probe = (specifier: string) =>
		spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`const m = await import(${JSON.stringify(specifier)}); console.log(Object.keys(m).sort().join(" "));`,
			],
			{ cwd: join(dir, "package"), encoding: "utf8" },
		);
	const room = probe("peer-file-send/p2p/room.js");
	assert.equal(room.status, 0, room.stderr);
	assert.equal(
		room.stdout.trim(),
		"createIdentity exportIdentity importIdentity join",
	);
	const id = probe("peer-file-send/core/id.js");
	assert.equal(id.status, 0, id.stderr);
	assert.match(id.stdout, /\bappId\b.*\broomName\b/);
	const backend = probe("peer-file-send/cli/backend.js");
	assert.equal(backend.status, 0, backend.stderr);
	assert.equal(backend.stdout.trim(), "backend backends");
	const cli = probe("peer-file-send/cli/main.js");
	assert.notEqual(cli.status, 0);
	assert.match(cli.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);
});
