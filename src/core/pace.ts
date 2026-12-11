/** Speed in bytes per second over the recent span, and the seconds left at that speed; empty until measurable. */
export interface Estimate {
	readonly rate?: number;
	readonly left?: number;
}

export interface Pace {
	/** Records that `bytes` bytes were done at `time` ms. */
	add(bytes: number, time: number): void;
	estimate(total: number): Estimate;
	/** Forgets all samples, for a new start after a pause. */
	reset(): void;
}

/** A rate over the last `span` ms, from the oldest sample that the span still covers to the newest. */
export function pace(span = 5000): Pace {
	let samples: { bytes: number; time: number }[] = [];
	return {
		add(bytes, time) {
			samples.push({ bytes, time });
			while ((samples[1]?.time ?? time) <= time - span) samples.shift();
		},
		estimate(total) {
			const first = samples[0];
			const last = samples.at(-1);
			if (!first || !last || last.time - first.time < 500) return {};
			const rate =
				((last.bytes - first.bytes) * 1000) / (last.time - first.time);
			return rate > 0 ? { rate, left: (total - last.bytes) / rate } : { rate };
		},
		reset() {
			samples = [];
		},
	};
}
