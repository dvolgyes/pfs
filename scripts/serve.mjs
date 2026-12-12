import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

/**
 * A static file server on loopback for local tests of the built page.
 * Usage: node scripts/serve.mjs DIR PORT
 */

const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
};

const [dir = "dist/web", port = "4173"] = process.argv.slice(2);
const root = resolve(dir);

createServer(async (request, response) => {
	const name = normalize(new URL(request.url ?? "/", "http://x").pathname);
	const file = join(root, name.endsWith("/") ? `${name}index.html` : name);
	const type = types[extname(file)];
	const body =
		file.startsWith(root) && type !== undefined
			? await readFile(file).then(
					(data) => data,
					() => null,
				)
			: null;
	if (body === null) response.writeHead(404).end();
	else
		response
			.writeHead(200, {
				"content-type": type,
				"x-content-type-options": "nosniff",
				"cache-control": "no-store",
			})
			.end(body);
}).listen(Number(port), "127.0.0.1", () =>
	process.stderr.write(`serving ${root} at http://127.0.0.1:${port}/\n`),
);
