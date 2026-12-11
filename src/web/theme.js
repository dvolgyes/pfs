/**
 * Sets the theme before the first paint: the saved choice ("light" or "dark"), else the system theme. A classic
 * script, because a module runs after the first paint. When the browser blocks storage, this script stops and the
 * style sheet follows the system theme. theme.ts owns the setting and applies the same rule.
 */
{
	const saved = localStorage.getItem("peer-file-send.theme");
	const dark = matchMedia("(prefers-color-scheme: dark)").matches;
	document.documentElement.dataset.theme =
		saved === "light" || saved === "dark" ? saved : dark ? "dark" : "light";
}
