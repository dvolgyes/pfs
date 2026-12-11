import { defineConfig, devices } from "@playwright/test";

const port = 4173;

export default defineConfig({
	testDir: "tests/browser",
	fullyParallel: true,
	workers: 2,
	reporter: "list",
	use: { baseURL: `http://127.0.0.1:${port}` },
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{ name: "firefox", use: { ...devices["Desktop Firefox"] } },
	],
	webServer: {
		command: `node scripts/serve.mjs dist/web ${port}`,
		url: `http://127.0.0.1:${port}/`,
		reuseExistingServer: false,
	},
});
