import { defineConfig, devices } from "@playwright/test";
import { origin, port } from "./tests/browser/origin.ts";

export default defineConfig({
	testDir: "tests/browser",
	fullyParallel: true,
	workers: 2,
	reporter: "list",
	use: { baseURL: origin },
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{ name: "firefox", use: { ...devices["Desktop Firefox"] } },
	],
	webServer: {
		command: `node dist/src/build/serve.js dist/web ${port}`,
		url: origin,
		reuseExistingServer: false,
	},
});
