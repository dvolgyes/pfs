/**
 * Sets the theme and the browser bar colour before the first paint: the saved choice ("light" or "dark"), else the
 * system theme. A classic script, because a module runs after the first paint. When the browser blocks storage, as
 * Firefox does for a site whose data the user blocks, the system theme applies. prefs.ts owns the setting and applies
 * the same rule.
 */
{
	let saved = null;
	try {
		saved = localStorage.getItem("peer-file-send.theme");
	} catch {}
	const dark = matchMedia("(prefers-color-scheme: dark)").matches;
	const theme =
		saved === "light" || saved === "dark" ? saved : dark ? "dark" : "light";
	document.documentElement.dataset.theme = theme;
	const bar = document.querySelector('meta[name="theme-color"]');
	if (bar) bar.content = bar.dataset[theme];
}
