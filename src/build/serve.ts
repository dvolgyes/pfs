/**
 * A static file server on loopback for local tests of a built page.
 * As a script: node serve.js DIR PORT [PREFIX]; the line on stderr names the address.
 */

import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const types: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".webmanifest": "application/manifest+json",
	".txt": "text/plain; charset=utf-8",
	".json": "application/json",
};

/** A path that starts and ends with "/", such as "/" or "/pfs/". */
const prefixes = /^\/(?:[^/]+\/)*$/;

export type Served = { readonly server: Server; readonly url: string };

/**
 * Serves `dir` on 127.0.0.1 under `prefix`, as GitHub Pages serves a project page ("/pfs/"); other paths get 404.
 * Port 0 picks a free port.
 */
export async function serve(
	dir: string,
	port: number,
	prefix = "/",
): Promise<Served> {
	if (!prefixes.test(prefix))
		throw new Error(`The prefix ${prefix} must start and end with "/".`);
	if (!Number.isInteger(port) || port < 0 || port > 65535)
		throw new Error(`The port ${port} is not 0 to 65535.`);
	const root = resolve(dir);
	const server = createServer(async (request, response) => {
		const name = normalize(new URL(request.url ?? "/", "http://x").pathname);
		const rest = name.slice(prefix.length - 1);
		const file = join(root, rest.endsWith("/") ? `${rest}index.html` : rest);
		const type = types[extname(file)];
		const body =
			name.startsWith(prefix) && file.startsWith(root) && type !== undefined
				? await readFile(file).then(
						(data) => data,
						() => null,
					)
				: null;
		if (body === null || type === undefined) response.writeHead(404).end();
		else
			response
				.writeHead(200, {
					"content-type": type,
					"x-content-type-options": "nosniff",
					"cache-control": "no-store",
				})
				.end(body);
	});
	await new Promise<void>((done, fail) => {
		server.once("error", fail);
		server.listen(port, "127.0.0.1", done);
	});
	const { port: bound } = server.address() as AddressInfo;
	return { server, url: `http://127.0.0.1:${bound}${prefix}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [dir = "dist/web", port = "4173", prefix = "/"] = process.argv.slice(2);
	const { url } = await serve(dir, Number(port), prefix);
	process.stderr.write(`serving ${resolve(dir)} at ${url}\n`);
}
