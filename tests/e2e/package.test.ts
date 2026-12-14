import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	access,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Packs what the release publishes: the package files, with the shrinkwrap cut to its runtime tree. */
async function pack(dir: string): Promise<string> {
	const stage = join(dir, "stage");
	for (const name of [
		"LICENSE",
		"README.md",
		"package.json",
		"npm-shrinkwrap.json",
		"dist/src",
	]) {
		await cp(join(root, name), join(stage, name), { recursive: true });
	}
	await run(process.execPath, [
		join(root, "scripts/shrinkwrap.mjs"),
		join(stage, "npm-shrinkwrap.json"),
	]);
	const { stdout } = await run(
		"npm",
		["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
		{ cwd: stage },
	);
	return stdout;
}

async function forward(
	path: string,
	accept: string | undefined,
	response: ServerResponse,
): Promise<void> {
	const upstream = await fetch(new URL(path, "https://registry.npmjs.org/"), {
		headers: accept ? { accept } : {},
	});
	response.statusCode = upstream.status;
	response.setHeader(
		"content-type",
		upstream.headers.get("content-type") ?? "application/json",
	);
	response.end(Buffer.from(await upstream.arrayBuffer()));
}

/** A loopback registry that serves one packed package and forwards the rest to npm; npm applies a shrinkwrap only to a registry package. */
async function registry(
	tarball: string,
): Promise<{ url: string; close: () => Promise<void> }> {
	const bytes = await readFile(tarball);
	const { stdout } = await run("tar", [
		"-xzOf",
		tarball,
		"package/package.json",
	]);
	const manifest = JSON.parse(stdout) as { name: string; version: string };
	const listed = await run("tar", ["-tzf", tarball]);
	const _hasShrinkwrap = listed.stdout
		.split("\n")
		.includes("package/npm-shrinkwrap.json");
	const server = createServer((request, response) => {
		const { port } = server.address() as AddressInfo;
		if (request.url === `/${manifest.name}`) {
			const dist = {
				tarball: `http://127.0.0.1:${port}/${manifest.name}.tgz`,
				integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
				shasum: createHash("sha1").update(bytes).digest("hex"),
			};
			response.setHeader("content-type", "application/json");
			response.end(
				JSON.stringify({
					name: manifest.name,
					"dist-tags": { latest: manifest.version },
					versions: {
						[manifest.version]: { ...manifest, _hasShrinkwrap, dist },
					},
				}),
			);
		} else if (request.url === `/${manifest.name}.tgz`) {
			response.end(bytes);
		} else {
			void forward(request.url ?? "/", request.headers.accept, response);
		}
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}/`,
		close: () => new Promise((done) => server.close(() => done())),
	};
}
const root = fileURLToPath(new URL("../../../", import.meta.url));
const allowed =
	/^(LICENSE|README\.md|package\.json|npm-shrinkwrap\.json|dist\/src\/(build|cli|core|p2p|testing|vendor|web)\/.+)$/;

test("the npm package holds only the CLI and its notices, and the packed CLI runs", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-pack-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const stdout = await pack(dir);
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
	const stdout = await pack(dir);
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
	assert.deepEqual(
		Object.entries(wrap.packages)
			.filter(([, entry]) => entry.dev)
			.map(([path]) => path),
		[],
		"npm installs the dev entries of a shipped shrinkwrap",
	);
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
	const stdout = await pack(dir);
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

test("a project that installs the packed package imports the core and the relay hub without the optional peers, and every export and a library page build with them", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-consumer-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const stdout = await pack(dir);
	const [packed] = JSON.parse(stdout) as { filename: string }[];
	assert.ok(packed);
	const app = join(dir, "app");
	await mkdir(app);
	await writeFile(
		join(app, "package.json"),
		JSON.stringify({ name: "demo-app", private: true, type: "module" }),
	);
	const npm = (args: string[]) =>
		run(
			"npm",
			[
				"install",
				"--prefer-offline",
				"--ignore-scripts",
				"--no-audit",
				"--no-fund",
				...args,
			],
			{ cwd: app },
		);
	const local = await registry(join(dir, packed.filename));
	t.after(local.close);
	await npm([
		`--registry=${local.url}`,
		"--replace-registry-host=never",
		"peer-file-send",
	]);
	const lock = JSON.parse(
		await readFile(join(app, "package-lock.json"), "utf8"),
	) as { packages: Record<string, { extraneous?: boolean }> };
	assert.deepEqual(
		Object.entries(lock.packages)
			.filter(([, entry]) => entry.extraneous)
			.map(([path]) => path),
		[],
	);
	const probe = (specifier: string) =>
		spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`const m = await import(${JSON.stringify(specifier)}); console.log(Object.keys(m).sort().join(" "));`,
			],
			{ cwd: app, encoding: "utf8" },
		);
	await run("npm", ["prune", "--ignore-scripts", "--no-audit", "--no-fund"], {
		cwd: app,
	});
	for (const module of [
		"core/id",
		"core/check",
		"p2p/room",
		"web/draw",
		"testing/hub",
	]) {
		const loaded = probe(`peer-file-send/${module}.js`);
		assert.equal(loaded.status, 0, `${module}: ${loaded.stderr}`);
	}

	const manifest = JSON.parse(
		await readFile(join(root, "package.json"), "utf8"),
	) as {
		devDependencies: Record<string, string>;
		peerDependencies: Record<string, string>;
	};
	await npm(
		Object.keys(manifest.peerDependencies).map(
			(name) => `${name}@${manifest.devDependencies[name]}`,
		),
	);
	const exported: Record<string, string> = {
		"core/check": "count fields isToken member text token",
		"build/web": "build extensible sources",
		"build/licenses": "inventory",
		"build/serve": "serve",
		"testing/hub": "RelayHub kinds",
		"testing/bridge": "bridge relayArgs",
		"testing/fixtures": "offline test",
		"web/draw": "draw",
	};
	for (const [module, names] of Object.entries(exported)) {
		const loaded = probe(`peer-file-send/${module}.js`);
		assert.equal(loaded.status, 0, `${module}: ${loaded.stderr}`);
		assert.equal(loaded.stdout.trim(), names, module);
	}
	const page = probe("peer-file-send/web/main.js");
	assert.match(page.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);

	await mkdir(join(app, "page"));
	await mkdir(join(app, "src"));
	await writeFile(
		join(app, "page/index.html"),
		'<!doctype html>\n<meta http-equiv="Content-Security-Policy" content="%CSP%">\n<script src="theme.js"></script>\n<script type="importmap">{}</script>\n<script type="module" src="src/main.js"></script>\n<svg id="qr"><path/></svg>\n',
	);
	await writeFile(
		join(app, "src/main.js"),
		'import { draw } from "peer-file-send/web/draw.js";\ndraw(document.querySelector("#qr"), "demo");\n',
	);
	await writeFile(
		join(app, "build.mjs"),
		`import { build } from "peer-file-send/build/web.js";\nawait build(${JSON.stringify(
			{
				site: join(app, "site"),
				page: join(app, "page"),
				assets: [],
				modules: { src: join(app, "src") },
				app: "demo-app",
				library: true,
				scanner: false,
			},
		)});\n`,
	);
	const built = spawnSync(process.execPath, ["build.mjs"], {
		cwd: app,
		encoding: "utf8",
	});
	assert.equal(built.status, 0, built.stderr);
	const html = await readFile(join(app, "site/index.html"), "utf8");
	assert.match(html, /"peer-file-send\/":"\.\/vendor\/peer-file-send\/"/);
	assert.doesNotMatch(html, /wasm-unsafe-eval|barcode-detector/);
	await access(join(app, "site/vendor/peer-file-send/web/draw.js"));
	await assert.rejects(
		access(join(app, "site/vendor/peer-file-send/web/draw.d.ts")),
	);
	assert.match(
		await readFile(join(app, "site/sw.js"), "utf8"),
		/const app = "demo-app"/,
	);
});
