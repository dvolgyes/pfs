import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const allowed =
	/^(LICENSE|README\.md|package\.json|dist\/src\/(cli|core|p2p|vendor)\/.+)$/;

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
