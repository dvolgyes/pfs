import { createInterface } from "node:readline/promises";
import { pace } from "../core/pace.ts";
import type { Report } from "../p2p/sender.ts";

const units = ["B", "KiB", "MiB", "GiB", "TiB"];

/** A byte count for people: whole bytes below 1 KiB, else one decimal in binary units. */
export function size(bytes: number): string {
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return unit === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[unit]}`;
}

/** Seconds as m:ss or h:mm:ss. */
export function duration(seconds: number): string {
	const whole = Math.ceil(seconds);
	const parts = [
		Math.floor(whole / 3600),
		Math.floor(whole / 60) % 60,
		whole % 60,
	];
	const shown = parts[0] ? parts : parts.slice(1);
	return shown
		.map((part, index) =>
			index === 0 ? String(part) : String(part).padStart(2, "0"),
		)
		.join(":");
}

/**
 * Status lines and problems on stderr. On a terminal, progress is one line that is rewritten at most four times a
 * second; elsewhere only the status lines appear.
 */
export function report(stream: NodeJS.WriteStream, now = Date.now): Report {
	const meter = pace();
	let drawn = 0;
	let open = false;
	const line = (text: string) => {
		if (open) stream.write("\r\u001b[K");
		open = false;
		stream.write(`${text}\n`);
	};
	return {
		status(text) {
			meter.reset();
			line(text);
		},
		problem(text) {
			line(text);
		},
		progress(stored, total) {
			const time = now();
			meter.add(stored, time);
			if (!stream.isTTY || (time - drawn < 250 && stored < total)) return;
			drawn = time;
			const { rate, left } = meter.estimate(total);
			const percent = total === 0 ? 100 : Math.floor((stored * 100) / total);
			const speed = rate === undefined ? "" : `, ${size(rate)}/s`;
			const eta = left === undefined ? "" : `, ${duration(left)} left`;
			stream.write(`\r\u001b[K${percent}% of ${size(total)}${speed}${eta}`);
			open = true;
		},
	};
}

/** Asks a yes-or-no question on stderr and reads the answer from stdin; no answer counts as no. */
export async function ask(question: string): Promise<boolean> {
	const reader = createInterface({
		input: process.stdin,
		output: process.stderr,
		terminal: process.stdin.isTTY === true,
	});
	const ended = new Promise<string>((done) =>
		reader.once("close", () => done("")),
	);
	const answer = await Promise.race([
		reader.question(`${question} [y/N] `),
		ended,
	]);
	reader.close();
	return /^\s*y(es)?\s*$/i.test(answer);
}
