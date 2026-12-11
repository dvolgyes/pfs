/**
 * The transfer view of the page: a status line, a progress bar, and a line with the speed and the time left.
 * All text reaches the page through textContent.
 */

import { pace } from "../core/pace.ts";
import type { Report } from "../p2p/sender.ts";

/** A byte count for people: 1 decimal place from kB on. */
export function size(bytes: number): string {
	const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"];
	const step = Math.min(
		units.length - 1,
		Math.max(0, Math.floor(Math.log10(Math.max(bytes, 1)) / 3)),
	);
	return new Intl.NumberFormat(undefined, {
		style: "unit",
		unit: units[step],
		unitDisplay: "short",
		maximumFractionDigits: step === 0 ? 0 : 1,
	}).format(bytes / 1000 ** step);
}

/** The time left, rounded up: seconds under a minute, minutes under 2 hours, else hours with 1 decimal place. */
export function left(seconds: number): string {
	const [unit, value, digits] =
		seconds < 60
			? ["second", Math.ceil(seconds), 0]
			: seconds < 7200
				? ["minute", Math.ceil(seconds / 60), 0]
				: ["hour", seconds / 3600, 1];
	return `${new Intl.NumberFormat(undefined, {
		style: "unit",
		unit,
		unitDisplay: "long",
		maximumFractionDigits: digits,
	}).format(value)} left`;
}

export interface View {
	readonly status: HTMLElement;
	readonly bar: HTMLProgressElement;
	readonly meter: HTMLElement;
}

/** Shows the view as a fresh one: the status text, no bar, and no meter line. */
export function reset(view: View, text: string): void {
	view.status.classList.remove("error", "settled");
	view.status.lastChild?.replaceWith(text);
	view.bar.hidden = true;
	view.bar.removeAttribute("value");
	view.meter.textContent = "";
}

/** A Report that writes into the view; the meter line changes at most every `every` ms, so that it stays readable. */
export function report(
	view: View,
	now = () => performance.now(),
	every = 500,
): Report & { readonly settle: (text: string) => void } {
	const speed = pace();
	let shown = -Infinity;
	const say = (text: string) => view.status.lastChild?.replaceWith(text);
	return {
		status(text) {
			speed.reset();
			say(text);
		},
		problem(text) {
			view.status.classList.add("error");
			say(text);
		},
		progress(stored, total) {
			const time = now();
			speed.add(stored, time);
			view.bar.hidden = false;
			view.bar.max = Math.max(total, 1);
			view.bar.value = stored;
			if (time - shown < every && stored < total) return;
			shown = time;
			const percent = Math.floor((stored / Math.max(total, 1)) * 100);
			const { rate, left: rest } = speed.estimate(total);
			view.meter.textContent = [
				`${percent}% of ${size(total)}`,
				...(rate === undefined || stored >= total ? [] : [`${size(rate)}/s`]),
				...(rest === undefined || stored >= total ? [] : [left(rest)]),
			].join(", ");
		},
		settle(text) {
			view.status.classList.add("settled");
			say(text);
		},
	};
}
