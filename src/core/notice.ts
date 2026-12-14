/**
 * The licence inventory that the build writes to licenses.json (src/build/licenses.ts): the project, each direct
 * dependency with its indirect ones, and the code and fonts bundled from outside npm. The CLI prints it and the page
 * shows it. `text` is the page path of a licence text, where the page serves one.
 */

export interface Part {
	readonly name: string;
	readonly version: string;
	readonly license: string;
	readonly text?: string;
}

export interface Direct extends Part {
	/** Where the dependency runs: "command line", "page", or both. */
	readonly use: readonly string[];
	readonly indirect: readonly Part[];
}

export interface Bundled {
	readonly name: string;
	readonly license: string;
	readonly use: readonly string[];
	readonly text?: string;
}

export interface Notice {
	readonly project: Part & { readonly copyright: string };
	readonly direct: readonly Direct[];
	readonly bundled: readonly Bundled[];
}

type Fields = Record<string, unknown>;

const record = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

const has = (value: Fields, names: readonly string[]) =>
	names.every((name) => typeof value[name] === "string") &&
	(value.text === undefined || typeof value.text === "string");

const part = (value: unknown) =>
	record(value) && has(value, ["name", "version", "license"]);

const direct = (value: unknown) =>
	record(value) &&
	part(value) &&
	strings(value.use) &&
	Array.isArray(value.indirect) &&
	value.indirect.every(part);

const bundled = (value: unknown) =>
	record(value) && has(value, ["name", "license"]) && strings(value.use);

/** The inventory in `data`, or undefined when `data` does not have its format. */
export function notice(data: unknown): Notice | undefined {
	if (!record(data)) return undefined;
	const { project, direct: listed, bundled: extra } = data;
	const valid =
		record(project) &&
		part(project) &&
		typeof project.copyright === "string" &&
		Array.isArray(listed) &&
		listed.every(direct) &&
		Array.isArray(extra) &&
		extra.every(bundled);
	return valid ? (data as unknown as Notice) : undefined;
}
