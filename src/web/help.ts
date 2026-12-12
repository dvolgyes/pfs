/**
 * The help dialog: how the page works, the motivation, and the licence inventory that the build writes
 * (src/core/licenses.json). The inventory loads on the first open, passes the `notice` format check, and reaches the
 * page only as text nodes; a licence path becomes a link only when it stays on the page's own origin.
 */

import { type Notice, notice } from "../core/notice.ts";

type Entry = {
	readonly name: string;
	readonly license: string;
	readonly text?: string;
};

/** A same-origin URL for the licence text at `path`, or undefined when the path leaves the page's origin. */
function local(path: string | undefined): string | undefined {
	if (path === undefined) return undefined;
	const url = new URL(path, document.baseURI);
	return url.origin === location.origin ? url.href : undefined;
}

function element<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	return node;
}

/** The entry's label, as a link to its licence text when the page serves one. */
function label(entry: Entry, text: string): HTMLElement {
	const href = local(entry.text);
	if (href === undefined) return element("span", text);
	const link = element("a", text);
	link.href = href;
	link.target = "_blank";
	return link;
}

const version = (entry: Entry & { readonly version: string }) =>
	`${entry.name} ${entry.version}, ${entry.license}`;

/** The inventory as a project line, a list of direct dependencies with nested indirect ones, and the bundled list. */
function render(data: Notice): HTMLElement[] {
	const project = element("p");
	project.append(
		label(data.project, version(data.project)),
		element("br"),
		data.project.copyright,
	);
	const direct = element("ul");
	for (const part of data.direct) {
		const item = element("li");
		item.append(
			label(part, version(part)),
			element("small", part.use.join(" and ")),
		);
		if (part.indirect.length > 0) {
			const nested = element("ul");
			for (const inner of part.indirect) {
				const row = element("li");
				row.append(label(inner, version(inner)));
				nested.append(row);
			}
			item.append(nested);
		}
		direct.append(item);
	}
	const bundled = element("ul");
	for (const extra of data.bundled) {
		const item = element("li");
		item.append(
			label(extra, `${extra.name}, ${extra.license}`),
			element("small", extra.use.join(" and ")),
		);
		bundled.append(item);
	}
	return [
		project,
		element("p", "Dependencies, with the indirect ones nested:"),
		direct,
		element("p", "Bundled code and fonts:"),
		bundled,
	];
}

async function load(): Promise<Notice | undefined> {
	const response = await fetch(
		new URL("../core/licenses.json", import.meta.url),
	);
	return response.ok ? notice(await response.json()) : undefined;
}

/** Opens `dialog` from `button`, and fills `list` with the licence inventory on the first open. */
export function help(
	button: HTMLButtonElement,
	dialog: HTMLDialogElement,
	list: HTMLElement,
): void {
	let loading: Promise<void> | undefined;
	const fill = async () => {
		const data = await load().catch((error: Error) => {
			console.warn(error.message);
			return undefined;
		});
		list.replaceChildren(
			...(data === undefined
				? [element("p", "The licence list did not load.")]
				: render(data)),
		);
	};
	button.addEventListener("click", () => {
		dialog.showModal();
		loading ??= fill();
	});
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
	});
}
