/**
 * The saved choices of the page, in local storage with no expiry, so that they last across visits on this browser:
 * the theme and the kind of transfer key. Each app keeps them under its own name, because the pages of one origin share
 * local storage. Without a saved theme the page follows the operating system; theme.js
 * applies the same rule before the first paint. A value that is not one of the current choices counts as not saved.
 */

export type Choice = "system" | "light" | "dark";

/** The kinds of transfer key, as the values of the page's key select. */
export type Key = "64" | "128" | "words";

/** The saved values of one app, as `<app>.theme` and `<app>.key` in local storage. */
export type Store = {
	readonly get: (name: string) => string | null;
	readonly set: (name: string, value: string) => void;
	readonly remove: (name: string) => void;
};

const query = "(prefers-color-scheme: dark)";
const keys: readonly Key[] = ["64", "128", "words"];

/** The saved theme; "system" when nothing is saved or storage is not available. */
export function saved(store: Store | undefined): Choice {
	const value = store?.get("theme");
	return value === "light" || value === "dark" ? value : "system";
}

/** The local storage of `app`, or undefined when the browser blocks it (for example with storage turned off for the site). */
export function storage(app: string): Store | undefined {
	let local: Storage;
	try {
		local = localStorage;
	} catch {
		return undefined;
	}
	const at = (name: string) => `${app}.${name}`;
	return {
		get: (name) => local.getItem(at(name)),
		set: (name, value) => local.setItem(at(name), value),
		remove: (name) => local.removeItem(at(name)),
	};
}

/**
 * Sets the page theme and the browser bar colour for a choice, resolving "system" with the operating system setting.
 * The bar's `theme-color` meta holds the colour of each theme in its `data-light` and `data-dark` attributes.
 */
export function apply(root: HTMLElement, choice: Choice): void {
	const theme =
		choice === "system"
			? matchMedia(query).matches
				? "dark"
				: "light"
			: choice;
	root.dataset.theme = theme;
	const bar = root.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
	const color = bar?.dataset[theme];
	if (bar && color !== undefined) bar.content = color;
}

/** Saves and applies a choice; "system" removes the saved value. */
export function choose(
	root: HTMLElement,
	store: Store | undefined,
	choice: Choice,
): void {
	if (choice === "system") store?.remove("theme");
	else store?.set("theme", choice);
	apply(root, choice);
}

/** Follows changes of the operating system theme while no theme is saved, and calls `changed` after each. */
export function follow(
	root: HTMLElement,
	store: Store | undefined,
	changed: () => void,
): void {
	matchMedia(query).addEventListener("change", () => {
		if (saved(store) !== "system") return;
		apply(root, "system");
		changed();
	});
}

/** The saved key kind; 128 bits when nothing valid is saved, for example the 96 bits that older pages offered. */
export function key(store: Store | undefined): Key {
	const value = store?.get("key");
	return keys.find((kind) => kind === value) ?? "128";
}

/** Saves a key kind; a value that is not a key kind is not saved. */
export function keep(store: Store | undefined, value: string): void {
	const kind = keys.find((kind) => kind === value);
	if (kind !== undefined) store?.set("key", kind);
}
