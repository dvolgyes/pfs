/** Peer text for a terminal or a page: what the peer wrote, without any character that can act instead of show. */

const hidden = /[\p{C}\p{Zl}\p{Zp}]/gu;

/**
 * `text` with each control, format, private-use, unassigned or surrogate code point and each line or paragraph
 * separator replaced by U+FFFD, and cut to at most `limit` code points with an ellipsis as the last one.
 * HTML stays as text: the page must still set it with `textContent`.
 */
export function shown(text: string, limit: number): string {
	const points = Array.from(text.replace(hidden, "�"));
	return points.length <= limit
		? points.join("")
		: `${points.slice(0, limit - 1).join("")}…`;
}
