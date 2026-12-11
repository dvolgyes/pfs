import assert from "node:assert/strict";
import { test } from "node:test";
import { create, link } from "../../src/core/id.ts";
import { encode, path, terminal } from "../../src/core/qr.ts";

const base = "https://dvolgyes.github.io/peer-file-send/";

test("the production link fits version 4 with medium error correction", async () => {
	for (let index = 0; index < 20; index++) {
		const code = encode(link(base, await create()));
		assert.equal(code.version, 4);
		assert.ok(code.errorCorrectionLevel.ordinal >= 1);
		assert.equal(code.size, 33);
	}
});

test("a local link and a link with a long path still encode", async () => {
	const id = await create();
	assert.ok(encode(link("http://127.0.0.1:43210/", id)).version <= 4);
	assert.ok(
		encode(link("https://example.org/a/very/long/Path/", id)).version <= 6,
	);
	assert.ok(encode(`https://user@例え.jp/${id}`).version >= 1);
});

test("the terminal form is black on white, two module rows per line, with a quiet zone", async () => {
	const code = encode(link(base, await create()));
	const lines = terminal(code).split("\n");
	assert.equal(lines.length, Math.ceil((code.size + 8) / 2));
	for (const line of lines) {
		assert.ok(line.startsWith("\u001b[30;107m") && line.endsWith("\u001b[0m"));
		const body = line.slice(9, -4);
		assert.equal([...body].length, code.size + 8);
		assert.match(body, /^[ █▀▄]+$/u);
	}
	assert.equal(lines[0]?.slice(9, -4).trim(), "");
	assert.equal(lines[1]?.slice(9, -4).trim(), "");
	assert.ok(lines.length <= 21);
});

test("the terminal cells match the modules", async () => {
	const code = encode(link(base, await create()));
	const rows = terminal(code)
		.split("\n")
		.map((line) => [...line.slice(9, -4)]);
	for (let y = -4; y < code.size + 4; y++)
		for (let x = -4; x < code.size + 4; x++) {
			const cell = rows[Math.floor((y + 4) / 2)]?.[x + 4];
			const dark = (y + 4) % 2 === 0 ? "█▀" : "█▄";
			assert.equal(
				dark.includes(cell ?? ""),
				code.getModule(x, y),
				`${x},${y}`,
			);
		}
});

test("the SVG path covers exactly the dark modules", async () => {
	const code = encode(link(base, await create()));
	const parts: string[] = path(code).match(/M\d+ \d+h1v1h-1z/g) ?? [];
	assert.equal(parts.join(""), path(code));
	let dark = 0;
	for (let y = 0; y < code.size; y++)
		for (let x = 0; x < code.size; x++) if (code.getModule(x, y)) dark++;
	assert.equal(parts.length, dark);
	assert.ok(parts.includes("M0 0h1v1h-1z"));
});
