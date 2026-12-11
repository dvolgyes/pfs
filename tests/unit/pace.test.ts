import assert from "node:assert/strict";
import { test } from "node:test";
import { pace } from "../../src/core/pace.ts";

test("the rate covers the recent span and the time left follows from it", () => {
	const meter = pace(5000);
	assert.deepEqual(meter.estimate(100), {});
	for (let time = 0; time <= 10_000; time += 500)
		meter.add(time < 5000 ? time * 100 : 500_000 + (time - 5000) * 1000, time);
	const { rate, left } = meter.estimate(10_000_000);
	assert.equal(rate, 1_000_000);
	assert.equal(left, (10_000_000 - 5_500_000) / 1_000_000);
});

test("a reset starts a new estimate, so a pause does not lower the rate", () => {
	const meter = pace(5000);
	meter.add(0, 0);
	meter.add(1_000_000, 1000);
	meter.reset();
	meter.add(1_000_000, 60_000);
	assert.deepEqual(meter.estimate(2_000_000), {});
	meter.add(3_000_000, 61_000);
	assert.deepEqual(meter.estimate(5_000_000), { rate: 2_000_000, left: 1 });
});
