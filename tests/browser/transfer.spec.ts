import { randomBytes } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { relayArgs } from "../../src/testing/bridge.ts";
import { kinds } from "../../src/testing/hub.ts";
import { cli, digest, enter, mib, sender, test, undialog } from "./peers.ts";

test.describe.configure({ timeout: 120_000 });

test("the page sends a file and a message to the CLI, with progress", async ({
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
	await page.getByLabel("Message to receiver").fill("  Ann: the notes ");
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
		await expect(page.locator("#send .flight")).toBeVisible({
			timeout: 60_000,
		});
		await expect(page.getByLabel("Message to receiver")).toBeDisabled();
		await expect(page.locator("#send-status")).toHaveText(
			"Sent. Hash verified by the receiver.",
			{
				timeout: 60_000,
			},
		);
		await expect(
			page.getByRole("heading", { name: "File sent" }),
		).toBeVisible();
		await expect(page.locator("#sent-text")).toHaveText("Ann: the notes");
		expect(await receiver.exit, receiver.err.join("")).toBe(0);
		expect(receiver.err.join("")).toContain(
			'"page.bin", 8.0 MiB, with the message "Ann: the notes" (not verified).',
		);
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

test.describe("the page receives from the CLI", () => {
	test("through the save dialog, after it shows the offer", async ({
		page,
		hub,
		dir,
	}) => {
		const data = randomBytes(8 * mib);
		const file = join(dir, "cli.bin");
		await writeFile(file, data);
		const send = await sender(file, hub, ["--message", "Ann: the notes"]);
		try {
			await page.addInitScript(dialog);
			await enter(page, send.code);
			await expect(page.locator("#offer-name")).toHaveText("cli.bin", {
				timeout: 60_000,
			});
			await expect(page.locator("#offer-text")).toHaveText("Ann: the notes");
			const why = page.locator("#offer").getByText("Sender unverified");
			const explained = page.getByText(
				"Anyone who knows the transfer key can send you a file",
			);
			await expect(why).toBeVisible();
			await expect(explained).toBeHidden();
			await why.click();
			await expect(explained).toBeVisible();
			await expect(page.locator("#offer-size")).toHaveText("8.4 MB");
			await page.getByRole("button", { name: "Accept file" }).click();
			await expect(page.locator("#receive-status")).toHaveText(
				"Saved as picked-cli.bin. Hash verified.",
				{ timeout: 60_000 },
			);
			await expect(
				page.getByRole("heading", { name: "File received" }),
			).toBeVisible();
			expect(await send.run.exit, send.run.err.join("")).toBe(0);
		} finally {
			send.run.child.kill("SIGKILL");
			await test.info().attach("sender", { body: send.run.err.join("") });
		}
		expect(await stored(page, "picked-cli.bin")).toBe(digest(data));
		expect(await incoming(page)).toEqual([]);
	});

	test("through a download from the page storage that starts by itself, and again on Save, and deletes the copy on leaving", async ({
		page,
		hub,
		dir,
	}) => {
		const data = randomBytes(8 * mib);
		const file = join(dir, "cli.bin");
		await writeFile(file, data);
		const send = await sender(file, hub);
		const first = page.waitForEvent("download", { timeout: 90_000 });
		try {
			await page.addInitScript(undialog);
			await enter(page, send.code);
			expect(await page.evaluate(() => "showSaveFilePicker" in window)).toBe(
				false,
			);
			await expect(page.locator("#offer-name")).toHaveText("cli.bin", {
				timeout: 60_000,
			});
			await expect(page.locator("#offer-message")).toBeHidden();
			await expect(page.locator("#offer-none")).toHaveText(
				"No message included.",
			);
			await expect(
				page.locator("#offer").getByText("Sender unverified"),
			).toBeVisible();
			await page.getByRole("button", { name: "Accept file" }).click();
			await expect(page.locator("#save")).toBeVisible({ timeout: 60_000 });
			expect(await send.run.exit, send.run.err.join("")).toBe(0);
		} finally {
			send.run.child.kill("SIGKILL");
			await test.info().attach("sender", { body: send.run.err.join("") });
		}
		const auto = await first;
		expect(auto.suggestedFilename()).toBe("cli.bin");
		expect(digest(await readFile((await auto.path()) ?? ""))).toBe(
			digest(data),
		);
		expect(await incoming(page)).toHaveLength(1);
		const again = page.waitForEvent("download");
		await page.getByRole("button", { name: "Save the file" }).click();
		const saved = await again;
		expect(saved.suggestedFilename()).toBe("cli.bin");
		expect(digest(await readFile((await saved.path()) ?? ""))).toBe(
			digest(data),
		);
		await page.getByRole("button", { name: "Done" }).click();
		await expect.poll(() => incoming(page)).toEqual([]);
	});

	test("refuses when the user declines", async ({ page, hub, dir }) => {
		const file = join(dir, "cli.bin");
		await writeFile(file, randomBytes(1024));
		const send = await sender(file, hub);
		try {
			await enter(page, send.code);
			await page
				.getByRole("button", { name: "Decline" })
				.click({ timeout: 60_000 });
			await expect(page.locator("#receive-status")).toHaveText(
				"Declined. No file was transferred.",
			);
			await expect(
				page.getByRole("heading", { name: "File declined" }),
			).toBeVisible();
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
				.getByRole("button", { name: "Accept file" })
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

	test("shows the share at once, the amount, speed and time left at most twice a second, and only the amount at the end", async ({
		page,
	}) => {
		await page.goto("/");
		const lines = await page.evaluate(async () => {
			const url = "/src/web/progress.js";
			const { report } = await import(url);
			const byId = (id: string) => document.getElementById(id) as HTMLElement;
			const view = {
				status: byId("send-status"),
				bar: byId("send-progress") as HTMLProgressElement,
				percent: byId("send-percent"),
				trail: byId("send-trail"),
				meter: byId("send-meter"),
			};
			const look = () => [
				view.percent.textContent,
				view.trail.style.getPropertyValue("--done"),
				view.meter.textContent,
				view.bar.value,
			];
			let time = 0;
			const shown = report(view, () => time);
			const seen: unknown[] = [];
			shown.progress(0, 10_000_000);
			time = 1000;
			shown.progress(2_000_000, 10_000_000);
			seen.push(look());
			time = 1100;
			shown.progress(3_000_000, 10_000_000);
			seen.push(look());
			time = 5000;
			shown.progress(10_000_000, 10_000_000);
			seen.push(look());
			return seen;
		});
		expect(lines).toEqual([
			["20%", "20%", "2 MB of 10 MB, 2 MB/s, 4 seconds left", 2_000_000],
			["30%", "30%", "2 MB of 10 MB, 2 MB/s, 4 seconds left", 3_000_000],
			["100%", "100%", "10 MB of 10 MB", 10_000_000],
		]);
	});
});
