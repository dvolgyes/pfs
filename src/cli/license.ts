import { readFile } from "node:fs/promises";
import { type Notice, notice } from "../core/notice.ts";
import type { Parsed } from "./options.ts";

/** The inventory as plain text: one line for each part, indirect dependencies indented under their direct one. */
export function text(inventory: Notice): string {
	const { project } = inventory;
	const uses = (use: readonly string[]) => use.join(" and ");
	return [
		`${project.name} ${project.version}, ${project.license}`,
		project.copyright,
		"",
		"Dependencies (indirect ones are indented):",
		...inventory.direct.flatMap((part) => [
			`${part.name} ${part.version}, ${part.license}, ${uses(part.use)}`,
			...part.indirect.map(
				(one) => `  ${one.name} ${one.version}, ${one.license}`,
			),
		]),
		"",
		"Bundled code and fonts:",
		...inventory.bundled.map(
			(part) => `${part.name}, ${part.license}, ${uses(part.use)}`,
		),
		"",
	].join("\n");
}

/** The `license` command: prints the licence inventory that the build wrote next to the core modules. */
export async function license(
	args: readonly string[],
): Promise<Parsed<number>> {
	if (args.length > 0) return { misuse: "license takes no arguments." };
	const path = new URL("../core/licenses.json", import.meta.url);
	const data = await readFile(path, "utf8").then(JSON.parse, () => undefined);
	const found = notice(data);
	if (found === undefined) {
		process.stderr.write(
			"The licence list of this installation is missing or damaged.\n",
		);
		return 1;
	}
	process.stdout.write(text(found));
	return 0;
}
