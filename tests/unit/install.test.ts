import assert from "node:assert/strict";
import { test } from "node:test";
import { apple } from "../../src/web/install.ts";

const agents = {
	iphone:
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
	ipad: "Mozilla/5.0 (iPad; CPU OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.0.0 Mobile/15E148 Safari/604.1",
	mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
	android:
		"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
	windows:
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
};

test("iPhone and iPad browsers, Safari or not, install through Add to Home Screen", () => {
	assert.equal(apple(agents.iphone, 5), true);
	assert.equal(apple(agents.ipad, 5), true);
});

test("an iPad that asks for desktop pages reports a Mac with touch points", () => {
	assert.equal(apple(agents.mac, 5), true);
	assert.equal(apple(agents.mac, 0), false);
});

test("Android and desktop browsers are not iOS", () => {
	assert.equal(apple(agents.android, 5), false);
	assert.equal(apple(agents.windows, 0), false);
	assert.equal(apple(agents.windows, 10), false);
});
