/**
 * The theme setting: "system" follows the operating system and is the default; "light" and "dark" are saved in local
 * storage under one key, so they last across visits on this browser. theme.js applies the same rule before the first
 * paint.
 */

export type Choice = "system" | "light" | "dark";

const key = "peer-file-send.theme";
const query = "(prefers-color-scheme: dark)";

/** The saved choice; "system" when nothing is saved or storage is not available. */
export function saved(storage: Storage | undefined): Choice {
	const value = storage?.getItem(key);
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

/** Sets the page theme for a choice, resolving "system" with the operating system setting. */
export function apply(root: HTMLElement, choice: Choice): void {
	root.dataset.theme =
		choice === "system"
			? matchMedia(query).matches
				? "dark"
				: "light"
			: choice;
}

/** Saves and applies a choice; "system" removes the saved value. */
export function choose(
	root: HTMLElement,
	store: Storage | undefined,
	choice: Choice,
): void {
	if (choice === "system") store?.removeItem(key);
	else store?.setItem(key, choice);
	apply(root, choice);
}

/** Follows changes of the operating system theme while the choice is "system". */
export function follow(root: HTMLElement, store: Storage | undefined): void {
	matchMedia(query).addEventListener("change", () => {
		if (saved(store) === "system") apply(root, "system");
	});
}
