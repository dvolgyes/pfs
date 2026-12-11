import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";
import { kinds, RelayHub } from "../relay-hub/hub.ts";
import { bridge, relayArgs } from "./bridge.ts";

const main = fileURLToPath(
	new URL("../../dist/src/cli/main.js", import.meta.url),
);
const mib = 1024 * 1024;

/** A CLI process with its output; the test ends it if it still runs. */
function cli(args: readonly string[]) {
	const child = spawn(process.execPath, [main, ...args], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	const out: string[] = [];
	const err: string[] = [];
	child.stdout.setEncoding("utf8").on("data", (text: string) => {
		out.push(...text.split("\n").filter(Boolean));
	});
	child.stderr.setEncoding("utf8").on("data", (text: string) => {
		err.push(text);
	});
	const exit = once(child, "exit").then(([code]) => code as number | null);
	return { child, out, err, exit };
}

const digest = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

/**
 * A local relay hub that the page reaches through its default relay URLs, an empty folder, and a check that the
 * page logs no error.
 */
const test = base.extend<{ hub: RelayHub; dir: string; quiet: undefined }>({
	quiet: [
		async ({ page }, use) => {
			const seen: string[] = [];
			page.on("pageerror", (error) => seen.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") seen.push(message.text());
			});
			await use(undefined);
			expect(seen).toEqual([]);
		},
		{ auto: true },
	],
	hub: async ({ context }, use) => {
		const hub = await RelayHub.start(5);
		await bridge(context, hub);
		await use(hub);
		await hub.close();
	},
	// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures that a fixture needs from this pattern.
	dir: async ({}, use) => {
		const dir = await mkdtemp(join(tmpdir(), "peer-file-send-web-"));
		await use(dir);
		await rm(dir, { recursive: true, force: true });
	},
});

test.describe.configure({ timeout: 120_000 });

test("the page sends a file to the CLI, with progress", async ({
	page,
	hub,
	dir,
}) => {
	const data = randomBytes(8 * mib);
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "page.bin",
		mimeType: "application/octet-stream",
		buffer: data,
	});
	await expect(page.locator("#code")).not.toBeEmpty();
	const code = (await page.locator("#code").textContent()) ?? "";
	const receiver = cli([
		"receive",
		code,
		"--yes",
		"--max-bytes",
		String(data.length),
		"-o",
		dir,
		"--stun",
		"none",
		...relayArgs(hub),
	]);
	try {
		await expect(page.locator("#send-progress")).toBeVisible({
			timeout: 60_000,
		});
		await expect(page.locator("#send-status")).toHaveText("Sent.", {
			timeout: 60_000,
		});
		expect(await receiver.exit, receiver.err.join("")).toBe(0);
	} finally {
		receiver.child.kill("SIGKILL");
		await test.info().attach("receiver", { body: receiver.err.join("") });
		await test.info().attach("relays", {
			body: JSON.stringify(
				kinds.flatMap((kind) =>
					hub.urls(kind).map((url) => [url, hub.stats(url)]),
				),
			),
		});
	}
	expect(await readdir(dir)).toEqual(["page.bin"]);
	expect(digest(await readFile(join(dir, "page.bin")))).toBe(digest(data));
	expect(await page.locator("#send-progress").getAttribute("value")).toBe(
		String(data.length),
	);
});

/** Starts a CLI sender for `file` and returns it with the code that it printed. */
async function sender(file: string, hub: RelayHub, extra: string[] = []) {
	const run = cli([
		"send",
		file,
		"--stun",
		"none",
		...relayArgs(hub),
		...extra,
	]);
	await expect
		.poll(() => run.out.length, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(2);
	return { run, code: run.out[0] ?? "" };
}

/** Opens the page and receives with `code`, as a user who types it. */
async function enter(page: Page, code: string): Promise<void> {
	await page.goto("/");
	await page.getByRole("button", { name: "Receive with a code" }).click();
	await page.locator("#entry-text").fill(code);
	await page.locator("#entry-text").press("Enter");
}

/** The names in the folder where the page keeps its copies. */
function incoming(page: Page): Promise<string[]> {
	return page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle("incoming", { create: true });
		const names: string[] = [];
		for await (const name of dir.keys()) names.push(name);
		return names;
	});
}

/** The SHA-256 of a file in the root of the page's origin-private file system. */
function stored(page: Page, name: string): Promise<string> {
	return page.evaluate(async (name) => {
		const root = await navigator.storage.getDirectory();
		const file = await (await root.getFileHandle(name)).getFile();
		const hash = await crypto.subtle.digest(
			"SHA-256",
			await file.arrayBuffer(),
		);
		return [...new Uint8Array(hash)]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("");
	}, name);
}

/**
 * A save dialog that, like the real one, needs a user activation; it returns a file in the origin-private file
 * system, so that no native dialog opens.
 */
function dialog(): void {
	Object.assign(window, {
		async showSaveFilePicker({ suggestedName }: { suggestedName: string }) {
			if (!navigator.userActivation.isActive)
				throw new DOMException("No user activation.", "SecurityError");
			const root = await navigator.storage.getDirectory();
			return root.getFileHandle(`picked-${suggestedName}`, { create: true });
		},
	});
}

/** A browser without a save dialog, as Firefox is. */
function undialog(): void {
	delete (Window.prototype as { showSaveFilePicker?: unknown })
		.showSaveFilePicker;
	delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
}

test.describe("the page receives from the CLI", () => {
	test("through the save dialog, after it shows the offer", async ({
		page,
		hub,
		dir,
	}) => {
		const data = randomBytes(8 * mib);
		const file = join(dir, "cli.bin");
		await writeFile(file, data);
		const send = await sender(file, hub, ["--from", "Ann"]);
		try {
			await page.addInitScript(dialog);
			await enter(page, send.code);
			await expect(page.locator("#offer-name")).toHaveText("cli.bin", {
				timeout: 60_000,
			});
			await expect(page.locator("#offer-from")).toHaveText(
				"From “Ann” (not verified)",
			);
			await expect(page.locator("#offer-size")).toHaveText("8.4 MB");
			await page.getByRole("button", { name: "Accept" }).click();
			await expect(page.locator("#receive-status")).toHaveText(
				"Saved as picked-cli.bin.",
				{ timeout: 60_000 },
			);
			expect(await send.run.exit, send.run.err.join("")).toBe(0);
		} finally {
			send.run.child.kill("SIGKILL");
			await test.info().attach("sender", { body: send.run.err.join("") });
		}
		expect(await stored(page, "picked-cli.bin")).toBe(digest(data));
		expect(await incoming(page)).toEqual([]);
	});

	test("through a download from the page storage, which it deletes on leaving", async ({
		page,
		hub,
		dir,
	}) => {
		const data = randomBytes(8 * mib);
		const file = join(dir, "cli.bin");
		await writeFile(file, data);
		const send = await sender(file, hub);
		try {
			await page.addInitScript(undialog);
			await enter(page, send.code);
			expect(await page.evaluate(() => "showSaveFilePicker" in window)).toBe(
				false,
			);
			await expect(page.locator("#offer-from")).toHaveText(
				"The sender gave no name.",
				{ timeout: 60_000 },
			);
			await page.getByRole("button", { name: "Accept" }).click();
			await expect(page.locator("#save")).toBeVisible({ timeout: 60_000 });
			expect(await send.run.exit, send.run.err.join("")).toBe(0);
		} finally {
			send.run.child.kill("SIGKILL");
			await test.info().attach("sender", { body: send.run.err.join("") });
		}
		expect(await incoming(page)).toHaveLength(1);
		const download = page.waitForEvent("download");
		await page.getByRole("button", { name: "Save the file" }).click();
		const saved = await download;
		expect(saved.suggestedFilename()).toBe("cli.bin");
		expect(digest(await readFile((await saved.path()) ?? ""))).toBe(
			digest(data),
		);
		await page.getByRole("button", { name: "Done" }).click();
		await expect.poll(() => incoming(page)).toEqual([]);
	});

	test("refuses when the user refuses", async ({ page, hub, dir }) => {
		const file = join(dir, "cli.bin");
		await writeFile(file, randomBytes(1024));
		const send = await sender(file, hub);
		try {
			await enter(page, send.code);
			await page
				.getByRole("button", { name: "Refuse" })
				.click({ timeout: 60_000 });
			await expect(page.locator("#receive-status")).toHaveText("Refused.");
			expect(await send.run.exit).toBe(1);
			expect(send.run.err.join("")).toMatch(/refused/);
		} finally {
			send.run.child.kill("SIGKILL");
		}
	});

	test("refuses a file larger than the free page storage, without asking", async ({
		page,
		hub,
		dir,
	}) => {
		const file = join(dir, "cli.bin");
		await writeFile(file, randomBytes(4096));
		const send = await sender(file, hub);
		try {
			await page.addInitScript(undialog);
			await page.addInitScript(() => {
				Object.defineProperty(StorageManager.prototype, "estimate", {
					value: async () => ({ quota: 3000, usage: 1000 }),
				});
			});
			await enter(page, send.code);
			await expect(page.locator("#receive-status")).toHaveText(
				"The file needs 4.1 kB, and this browser lets the page store 2 kB more. Receive it with the command-line tool or in a Chromium browser.",
				{ timeout: 60_000 },
			);
			await expect(page.locator("#choice")).toBeHidden();
			expect(await send.run.exit).toBe(1);
		} finally {
			send.run.child.kill("SIGKILL");
		}
		expect(await incoming(page)).toEqual([]);
	});

	test("deletes the copy when the user cancels during the transfer", async ({
		page,
		hub,
		dir,
	}) => {
		const file = join(dir, "cli.bin");
		await writeFile(file, randomBytes(64 * mib));
		const send = await sender(file, hub);
		try {
			await page.addInitScript(undialog);
			await enter(page, send.code);
			await page
				.getByRole("button", { name: "Accept" })
				.click({ timeout: 60_000 });
			await expect
				.poll(() =>
					page
						.locator("#receive-progress")
						.evaluate((bar) => Number((bar as HTMLProgressElement).value)),
				)
				.toBeGreaterThan(0);
			expect(await incoming(page)).toHaveLength(1);
			await page.getByRole("button", { name: "Cancel" }).click();
			expect(await send.run.exit).toBe(1);
			expect(send.run.err.join("")).toMatch(/receiver stopped/);
		} finally {
			send.run.child.kill("SIGKILL");
		}
		await expect.poll(() => incoming(page)).toEqual([]);
	});
});

test("the page deletes copies that no open page holds, and keeps held ones", async ({
	page,
	context,
}) => {
	await page.goto("/");
	const other = await context.newPage();
	await other.goto("/");
	await other.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle("incoming", { create: true });
		for (const id of ["left", "held"])
			await dir
				.getDirectoryHandle(id, { create: true })
				.then((own) => own.getFileHandle("copy", { create: true }));
		void navigator.locks.request(
			"peer-file-send/incoming/held",
			() => new Promise(() => {}),
		);
	});
	await expect
		.poll(() => other.evaluate(() => navigator.locks.query()))
		.toMatchObject({ held: [{ name: "peer-file-send/incoming/held" }] });
	await page.reload();
	await expect.poll(() => incoming(page)).toEqual(["held"]);
});

test.describe("the progress view", () => {
	test.use({ locale: "en-US" });

	test("shows the share, the speed and the time left, and only the share at the end", async ({
		page,
	}) => {
		await page.goto("/");
		const lines = await page.evaluate(async () => {
			const url = "/src/web/progress.js";
			const { report } = await import(url);
			const view = {
				status: document.getElementById("send-status"),
				bar: document.getElementById("send-progress") as HTMLProgressElement,
				meter: document.getElementById("send-meter"),
			};
			let time = 0;
			const shown = report(view, () => time);
			const seen: unknown[] = [];
			shown.progress(0, 10_000_000);
			time = 1000;
			shown.progress(2_000_000, 10_000_000);
			seen.push(view.meter?.textContent, view.bar.value, view.bar.hidden);
			time = 1100;
			shown.progress(3_000_000, 10_000_000);
			seen.push(view.meter?.textContent, view.bar.value);
			time = 5000;
			shown.progress(10_000_000, 10_000_000);
			seen.push(view.meter?.textContent);
			return seen;
		});
		expect(lines).toEqual([
			"20% of 10 MB, 2 MB/s, 4 seconds left",
			2_000_000,
			false,
			"20% of 10 MB, 2 MB/s, 4 seconds left",
			3_000_000,
			"100% of 10 MB",
		]);
	});
});
