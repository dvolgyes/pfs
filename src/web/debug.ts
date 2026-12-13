/**
 * The connection details of one flow: a button shows and hides a panel with the diagnosis of the shown attempt.
 * The panel is hidden until the user asks for it. It is filled through textContent and holds no addresses.
 */

import { type Attempt, explain, facts, follow } from "../core/diagnosis.ts";

export interface Parts {
	readonly button: HTMLButtonElement;
	readonly panel: HTMLElement;
	readonly verdict: HTMLElement;
	readonly list: HTMLElement;
}

export interface Details {
	/** Clears and hides the panel for a new flow, and returns the watch for its session; older watches go quiet. */
	readonly begin: () => (attempt: Attempt) => void;
}

function item(tag: "dt" | "dd", text: string): HTMLElement {
	const node = document.createElement(tag);
	node.textContent = text;
	return node;
}

export function details({ button, panel, verdict, list }: Parts): Details {
	let active: unknown;
	const draw = (attempt: Attempt | undefined) => {
		verdict.textContent = explain(attempt);
		list.replaceChildren(
			...facts(attempt).flatMap(([label, value]) => [
				item("dt", label),
				item("dd", value),
			]),
		);
	};
	const show = (open: boolean) => {
		panel.hidden = !open;
		button.setAttribute("aria-expanded", String(open));
	};
	button.addEventListener("click", () =>
		show(button.getAttribute("aria-expanded") !== "true"),
	);
	draw(undefined);
	return {
		begin() {
			const note = follow(draw);
			active = note;
			draw(undefined);
			show(false);
			return (attempt) => {
				if (active === note) note(attempt);
			};
		},
	};
}
