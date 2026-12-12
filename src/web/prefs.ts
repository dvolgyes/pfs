/**
 * The saved choices of the page, in local storage with no expiry, so that they last across visits on this browser:
 * the theme and the kind of transfer key. Without a saved theme the page follows the operating system; theme.js
 * applies the same rule before the first paint. A value that is not one of the current choices counts as not saved.
 */

export type Choice = "system" | "light" | "dark";

/** The kinds of transfer key, as the values of the page's key select. */
export type Key = "64" | "128" | "words";

const names = { theme: "peer-file-send.theme", key: "peer-file-send.key" };
const query = "(prefers-color-scheme: dark)";
const keys: readonly Key[] = ["64", "128", "words"];

/** The saved theme; "system" when nothing is saved or storage is not available. */
export function saved(store: Storage | undefined): Choice {
	const value = store?.getItem(names.theme);
	return value === "light" || value === "dark" ? value : "system";
}

/** Local storage, or undefined when the browser blocks it (for example with storage turned off for the site). */
export function storage(): Storage | undefined {
	try {
		return localStorage;
	} catch {
		return undefined;
	}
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
	store: Storage | undefined,
	choice: Choice,
): void {
	if (choice === "system") store?.removeItem(names.theme);
	else store?.setItem(names.theme, choice);
	apply(root, choice);
}

/** Follows changes of the operating system theme while no theme is saved, and calls `changed` after each. */
export function follow(
	root: HTMLElement,
	store: Storage | undefined,
	changed: () => void,
): void {
	matchMedia(query).addEventListener("change", () => {
		if (saved(store) !== "system") return;
		apply(root, "system");
		changed();
	});
}

/** The saved key kind; 128 bits when nothing valid is saved, for example the 96 bits that older pages offered. */
export function key(store: Storage | undefined): Key {
	const value = store?.getItem(names.key);
	return keys.find((kind) => kind === value) ?? "128";
}

/** Saves a key kind; a value that is not a key kind is not saved. */
export function keep(store: Storage | undefined, value: string): void {
	const kind = keys.find((kind) => kind === value);
	if (kind !== undefined) store?.setItem(names.key, kind);
}
