import assert from "node:assert/strict";
import { test } from "node:test";
import { Awake, type Lock, type Port } from "../../src/web/awake.ts";

class Fake implements Lock {
	released = false;
	async release(): Promise<void> {
		this.released = true;
	}
}

/** A browser that grants each request, or refuses it while `refuse` is set. */
function port(): Port & {
	shown: boolean;
	refuse: boolean;
	locks: Fake[];
	gate?: Promise<void>;
} {
	const fake = {
		shown: true,
		refuse: false,
		locks: [] as Fake[],
		gate: undefined as Promise<void> | undefined,
		visible: () => fake.shown,
		request: async () => {
			await fake.gate;
			if (fake.refuse) return undefined;
			const lock = new Fake();
			fake.locks.push(lock);
			return lock;
		},
	};
	return fake;
}

test("a holder gets one lock, and asking again while it holds asks the browser no more", async () => {
	const browser = port();
	const awake = new Awake(browser);
	await awake.need("send", true);
	await awake.keep();
	await awake.keep();
	assert.equal(browser.locks.length, 1);
	assert.equal(browser.locks[0]?.released, false);
});

test("the lock stays while any holder needs it, and goes with the last one", async () => {
	const browser = port();
	const awake = new Awake(browser);
	await awake.need("send", true);
	await awake.need("receive", true);
	await awake.need("send", false);
	assert.equal(browser.locks[0]?.released, false);
	await awake.need("receive", false);
	assert.equal(browser.locks[0]?.released, true);
	assert.equal(browser.locks.length, 1);
});

test("a lock that the browser dropped is asked for again only when the page is visible", async () => {
	const browser = port();
	const awake = new Awake(browser);
	await awake.need("send", true);
	browser.shown = false;
	(browser.locks[0] as Fake).released = true;
	await awake.keep();
	assert.equal(browser.locks.length, 1);
	browser.shown = true;
	await awake.keep();
	assert.equal(browser.locks.length, 2);
	assert.equal(browser.locks[1]?.released, false);
});

test("without holders the page asks for no lock", async () => {
	const browser = port();
	const awake = new Awake(browser);
	await awake.keep();
	await awake.need("send", false);
	assert.equal(browser.locks.length, 0);
});

test("a refused request is tried again at the next keep", async () => {
	const browser = port();
	const awake = new Awake(browser);
	browser.refuse = true;
	await awake.need("send", true);
	assert.equal(browser.locks.length, 0);
	browser.refuse = false;
	await awake.keep();
	assert.equal(browser.locks.length, 1);
});

test("calls during a pending request ask once, and a lock that arrives after the last holder left is released", async () => {
	const browser = port();
	const awake = new Awake(browser);
	let open = () => {};
	browser.gate = new Promise<void>((resolve) => {
		open = resolve;
	});
	const first = awake.need("send", true);
	const second = awake.keep();
	const gone = awake.need("send", false);
	open();
	await Promise.all([first, second, gone]);
	assert.equal(browser.locks.length, 1);
	assert.equal(browser.locks[0]?.released, true);
});
