import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "../../src/build/serve.ts";

/** The status of a GET for `path` as sent, without the URL normalization of fetch. */
async function status(url: string, path: string) {
	const { hostname, port } = new URL(url);
	const sent = request({ hostname, port, path });
	sent.end();
	const [answer] = (await once(sent, "response")) as [IncomingMessage];
	answer.resume();
	return answer.statusCode;
}

test("the server gives files only under its prefix and inside its folder, with their type", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pfs-serve-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await mkdir(join(dir, "web"));
	await writeFile(join(dir, "web/index.html"), "<p>page</p>");
	await writeFile(join(dir, "web/app.js"), "export {};");
	await writeFile(join(dir, "web/notes.md"), "untyped");
	await writeFile(join(dir, "secret.txt"), "outside");
	const { server, url } = await serve(join(dir, "web"), 0, "/pfs/");
	t.after(() => server.close());
	assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/pfs\/$/);
	const origin = new URL(url).origin;
	const get = (path: string) => fetch(`${origin}${path}`);
	const page = await get("/pfs/");
	assert.equal(page.status, 200);
	assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
	assert.equal(page.headers.get("x-content-type-options"), "nosniff");
	assert.equal(await page.text(), "<p>page</p>");
	const script = await get("/pfs/app.js");
	assert.equal(
		script.headers.get("content-type"),
		"text/javascript; charset=utf-8",
	);
	for (const path of [
		"/app.js",
		"/xyz/app.js",
		"/pfs/notes.md",
		"/pfs/missing.js",
		"/pfs/../secret.txt",
		"/pfs/%2e%2e/secret.txt",
		"/pfs/..%2fsecret.txt",
	])
		assert.equal(await status(url, path), 404, path);
});

test("the server refuses a prefix without slashes at both ends and a port outside 0 to 65535", async () => {
	for (const prefix of ["pfs/", "/pfs", "", "//"])
		await assert.rejects(serve(".", 0, prefix), /prefix/);
	for (const port of [-1, 65536, 1.5, Number.NaN])
		await assert.rejects(serve(".", port), /port/);
});
