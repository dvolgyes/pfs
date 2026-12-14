import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serve = fileURLToPath(
	new URL("../../dist/src/build/serve.js", import.meta.url),
);
const built = fileURLToPath(new URL("../../dist/web", import.meta.url));

/**
 * A copy of the built page in `dir`, served on a free loopback port under `prefix`, so that a test can change its
 * files or stop the server without touching the shared test server.
 */
export async function site(dir: string, prefix = "/") {
	const root = join(dir, "web");
	await cp(built, root, { recursive: true });
	const child = spawn(process.execPath, [serve, root, "0", prefix], {
		stdio: ["ignore", "ignore", "pipe"],
	});
	child.stderr.setEncoding("utf8");
	const [line] = (await once(child.stderr, "data")) as [string];
	const url = / at (\S+)/.exec(line)?.[1];
	if (url === undefined) throw new Error(`serve.js printed: ${line}`);
	const exit = once(child, "exit");
	return {
		root,
		url,
		async close() {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill();
				await exit;
			}
		},
	};
}
