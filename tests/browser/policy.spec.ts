import { expect, test } from "@playwright/test";
import { defaults, kinds } from "../../src/p2p/config.ts";

test.skip(
	({ browserName }) => browserName !== "chromium",
	"Only Chromium can resolve every host name to nothing, so that no socket leaves the machine.",
);

test.use({
	launchOptions: {
		args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
	},
});

test("the page may open sockets to its default relays and to no other host", async ({
	page,
}) => {
	await page.goto("/");
	const relays = kinds.flatMap((kind) => [...defaults[kind]]);
	const blocked = await page.evaluate(
		async (urls) => {
			const seen: string[] = [];
			document.addEventListener("securitypolicyviolation", (event) =>
				seen.push(event.blockedURI),
			);
			for (const url of urls) {
				const socket = new WebSocket(url);
				socket.addEventListener("error", () => {});
			}
			await new Promise((done) => setTimeout(done, 1000));
			return seen;
		},
		[...relays, "wss://relay.example.org/"],
	);
	expect(blocked).toEqual(["wss://relay.example.org/"]);
});
