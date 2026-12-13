import assert from "node:assert/strict";
import { test } from "node:test";
import { backends } from "../../src/cli/backend.ts";
import type { Attempt } from "../../src/core/diagnosis.ts";
import { watched } from "../../src/p2p/watch.ts";

/** Resolves when `ok` holds for a note, or rejects after `ms`. */
function until(
	notes: Attempt[],
	ok: (note: Attempt) => boolean,
	ms = 15_000,
): Promise<Attempt> {
	return new Promise((resolve, reject) => {
		const start = Date.now();
		const look = () => {
			const found = notes.find(ok);
			if (found) return resolve(found);
			if (Date.now() - start > ms)
				return reject(new Error(`no such note in ${JSON.stringify(notes)}`));
			setTimeout(look, 50);
		};
		look();
	});
}

for (const name of Object.keys(backends) as (keyof typeof backends)[]) {
	test(`${name}: a watched pair reports its attempt, the path and no address`, async (t) => {
		const base = await backends[name]();
		const one: Attempt[] = [];
		const two: Attempt[] = [];
		const A = watched(base, (note) => one.push(note));
		const B = watched(base, (note) => two.push(note));
		const a = new A({ iceServers: [] });
		const b = new B({ iceServers: [] });
		const idle = new A({ iceServers: [] });
		t.after(() => {
			a.close();
			b.close();
			idle.close();
		});
		const pass = (to: RTCPeerConnection) => (e: RTCPeerConnectionIceEvent) => {
			if (e.candidate)
				to.addIceCandidate(e.candidate).catch((error: unknown) => {
					if (to.signalingState !== "closed") throw error;
				});
		};
		a.addEventListener("icecandidate", pass(b));
		b.addEventListener("icecandidate", pass(a));
		a.createDataChannel("x");
		idle.createDataChannel("x");
		await idle.setLocalDescription(await idle.createOffer());
		await a.setLocalDescription(await a.createOffer());
		const offer = a.localDescription;
		assert.ok(offer);
		await b.setRemoteDescription(offer);
		await b.setLocalDescription(await b.createAnswer());
		const answer = b.localDescription;
		assert.ok(answer);
		await a.setRemoteDescription(answer);

		const seen = await until(
			one,
			(note) => note.state === "connected" || note.state === "completed",
		);
		const done = await until(one, (note) => note.path !== undefined);
		assert.equal(done.path, "private");
		assert.ok(seen.local.includes("host"), JSON.stringify(seen));
		await until(two, (note) => note.path === "private");
		assert.ok(one.every((note) => note.id === seen.id));
		const allowed = [
			"id",
			"state",
			"open",
			"local",
			"remote",
			"together",
			"path",
		];
		for (const note of [...one, ...two])
			for (const key of Object.keys(note))
				assert.ok(allowed.includes(key), key);
		a.close();
		await until(one, (note) => !note.open && note.path === "private");
	});
}
