import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { create, group } from "../../src/core/id.ts";
import { relayArgs } from "../../src/testing/bridge.ts";
import { cli, enter, sender, test, undialog } from "./peers.ts";

test.describe.configure({ timeout: 120_000 });

test("the send flow shows the connection details only after a click", async ({
	page,
	hub,
	dir,
}) => {
	await page.goto("/");
	await page.locator("#pick").setInputFiles({
		name: "page.bin",
		mimeType: "application/octet-stream",
		buffer: randomBytes(1024),
	});
	await expect(page.locator("#code")).not.toBeEmpty();
	const flow = page.locator("#send");
	const button = flow.getByRole("button", { name: "Connection details" });
	const panel = page.locator("#send-debug");
	await expect(button).toHaveAttribute("aria-expanded", "false");
	await expect(panel).toBeHidden();
	await button.click();
	await expect(button).toHaveAttribute("aria-expanded", "true");
	await expect(panel).toBeVisible();
	await expect(panel).toContainText("No connection attempt yet");
	await button.click();
	await expect(panel).toBeHidden();

	const code = (await page.locator("#code").textContent()) ?? "";
	const receiver = cli([
		"receive",
		code,
		"--yes",
		"--max-bytes",
		"1024",
		"-o",
		dir,
		"--stun",
		"none",
		...relayArgs(hub),
	]);
	try {
		await expect(page.locator("#send-status")).toHaveText(
			"Sent. Hash verified by the receiver.",
			{ timeout: 60_000 },
		);
		expect(await receiver.exit, receiver.err.join("")).toBe(0);
	} finally {
		receiver.child.kill("SIGKILL");
	}
	await expect(panel).toBeHidden();
	await button.click();
	await expect(panel.locator("p")).toHaveText(/^Connected directly/);
	await expect(panel.locator("dl")).toContainText("This device");
	await expect(panel.locator("dl")).toContainText("local address");
	await expect(panel).not.toContainText(/\d+\.\d+\.\d+\.\d+/);
});

test("the receive flow shows the connection details after a click, and a new flow clears and hides them", async ({
	page,
	hub,
	dir,
}) => {
	const file = join(dir, "a.txt");
	await writeFile(file, "hello");
	const send = await sender(file, hub);
	try {
		await page.addInitScript(undialog);
		await enter(page, send.code);
		const button = page
			.locator("#connect")
			.getByRole("button", { name: "Connection details" });
		const panel = page.locator("#connect-debug");
		await expect(panel).toBeHidden();
		await page.getByRole("button", { name: "Accept file" }).click();
		await expect(page.locator("#receive-status")).toHaveText(
			/^Received\. Hash verified\./,
			{ timeout: 60_000 },
		);
		await button.click();
		await expect(panel.locator("p")).toHaveText(/^Connected directly/);
		expect(await send.run.exit).toBe(0);

		await page
			.locator("#connect")
			.getByRole("button", { name: "Done" })
			.click();
		await page.locator("#entry-text").fill(group(await create(64)));
		await page.locator("#entry-text").press("Enter");
		await expect(page.locator("#connect")).toHaveAttribute(
			"data-stage",
			"looking",
		);
		await expect(panel).toBeHidden();
		await expect(button).toHaveAttribute("aria-expanded", "false");
		await button.click();
		await expect(panel.locator("p")).toHaveText(/^No connection attempt yet/);
		await expect(panel.locator("dl")).toBeEmpty();
	} finally {
		send.run.child.kill("SIGKILL");
	}
});
