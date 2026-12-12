import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

/**
 * A static file server on loopback for local tests of the built page.
 * Usage: node scripts/serve.mjs DIR PORT [PREFIX]
 * PREFIX is the path that the page is served under, as on GitHub Pages ("/pfs/"); other paths get 404. Port 0 picks a
 * free port; the line on stderr names the address.
 */

const types = {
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

const [dir = "dist/web", port = "4173", prefix = "/"] = process.argv.slice(2);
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
	if (body === null) response.writeHead(404).end();
	else
		response
			.writeHead(200, {
				"content-type": type,
				"x-content-type-options": "nosniff",
				"cache-control": "no-store",
			})
			.end(body);
});
server.listen(Number(port), "127.0.0.1", () =>
	process.stderr.write(
		`serving ${root} at http://127.0.0.1:${server.address().port}${prefix}\n`,
	),
);
