import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Attempt,
	candidate,
	explain,
	facts,
	follow,
	path,
	pick,
	together,
} from "../../src/core/diagnosis.ts";

const at = (kind: string, address: string) =>
	candidate(`candidate:1 1 udp 2113937151 ${address} 50000 typ ${kind}`);

test("a candidate line gives its kind and address", () => {
	assert.deepEqual(
		candidate(
			"candidate:4 1 UDP 2116025599 2a01:799:cd5:1f00:5605:dbff:fe75:22b4 48637 typ host",
		),
		{ kind: "host", address: "2a01:799:cd5:1f00:5605:dbff:fe75:22b4" },
	);
	assert.deepEqual(
		candidate(
			"a=candidate:0c61 1 udp 1679818751 51.175.206.135 34787 typ srflx raddr 192.168.10.153 rport 34787",
		),
		{ kind: "srflx", address: "51.175.206.135" },
	);
	assert.deepEqual(
		candidate(
			"candidate:1452198446 1 udp 2113937151 5509bc37-09e6-4c51-8957-acc09ca7ca41.local 52000 typ host generation 0",
		),
		{ kind: "host", address: "5509bc37-09e6-4c51-8957-acc09ca7ca41.local" },
	);
});

test("a line that is not a candidate of a known kind gives nothing", () => {
	for (const text of [
		"",
		"candidate:",
		"candidate:1 1 udp 1 10.0.0.1 5000 typ tunnel",
		"candidate:1 1 udp 1 10.0.0.1 5000 kind host",
		"candidate:1 1 udp 1 <b>x</b> 5000 typ host",
		"candidate:1 1 udp 1 fe80::1%eth0 5000 typ host",
		`candidate:1 1 udp 1 ${"a".repeat(300)}.local 5000 typ host`,
		"m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
	])
		assert.equal(candidate(text), undefined, text);
});

test("the path is a private network when both ends have private or link-local addresses", () => {
	const pairs = [
		["192.168.1.2", "192.168.1.3"],
		["10.0.0.2", "uuid-name.local"],
		["172.20.0.5", "169.254.10.1"],
		["100.118.254.107", "100.70.1.2"],
		["fd7a:115c:a1e0::1", "fe80::2"],
		["2a01:799:cd5:1f00::1", "2a01:799:cd5:1f00:5605:dbff:fe75:22b4"],
	] as const;
	for (const [one, two] of pairs) {
		const local = at("host", one);
		const remote = at("prflx", two);
		assert.ok(local && remote);
		assert.equal(path(local, remote), "private", `${one} ${two}`);
	}
});

test("the path is the internet when one end has a public address, and a relay when one end is a relay", () => {
	const home = at("host", "192.168.1.2");
	const far = at("srflx", "51.175.206.135");
	const six = at("host", "2a01:799:cd5:1f00::1");
	const other = at("host", "2a01:799:cd5:2f00::1");
	const relay = at("relay", "10.0.0.9");
	assert.ok(home && far && six && other && relay);
	assert.equal(path(home, far), "internet");
	assert.equal(path(six, other), "internet");
	assert.equal(path(home, relay), "relay");
});

test("together compares the public addresses of both sides, and is unknown without them", () => {
	const mine = [at("host", "192.168.1.2"), at("srflx", "51.175.206.135")];
	const same = [at("host", "x.local"), at("srflx", "51.175.206.135")];
	const elsewhere = [at("srflx", "84.2.3.4")];
	const hidden = [at("host", "y.local")];
	const ok = (list: ReturnType<typeof at>[]) =>
		list.filter((item) => item !== undefined);
	assert.equal(together(ok(mine), ok(same)), true);
	assert.equal(together(ok(mine), ok(elsewhere)), false);
	assert.equal(together(ok(mine), ok(hidden)), undefined);
	assert.equal(together([], ok(same)), undefined);
});

const attempt = (change: Partial<Attempt>): Attempt => ({
	id: 1,
	state: "checking",
	open: true,
	local: ["host", "srflx"],
	remote: ["host", "srflx"],
	...change,
});

test("the explanation tells the path of a connection", () => {
	assert.match(
		explain(attempt({ state: "connected", path: "private" })),
		/^Connected directly on a private network/,
	);
	assert.match(
		explain(attempt({ state: "completed", path: "internet" })),
		/^Connected directly over the internet/,
	);
	assert.match(
		explain(attempt({ state: "connected", path: "relay" })),
		/^Connected through a relay server/,
	);
	assert.match(explain(attempt({ state: "connected" })), /^Connected directly/);
});

test("the explanation tells why a direct connection failed", () => {
	const failed = { state: "failed" } as const;
	assert.match(
		explain(attempt({ ...failed, local: ["host"] })),
		/This device found no public address/,
	);
	assert.match(
		explain(attempt({ ...failed, remote: ["host"] })),
		/The other device found no public address/,
	);
	assert.match(
		explain(attempt({ ...failed, together: true })),
		/same router.*Guest Wi-Fi, client isolation or a VPN/,
	);
	assert.match(
		explain(attempt({ ...failed, together: false })),
		/The two networks do not allow a direct connection/,
	);
});

test("the explanation covers no attempt, a running attempt and an interruption", () => {
	assert.match(explain(undefined), /^No connection attempt yet/);
	assert.match(explain(attempt({ state: "new" })), /trying to connect/);
	assert.match(explain(attempt({ state: "checking" })), /trying to connect/);
	assert.match(
		explain(attempt({ state: "disconnected" })),
		/interrupted.*restore/,
	);
});

test("the facts name the kinds, the router check, the path and the state, but no address", () => {
	assert.deepEqual(
		facts(
			attempt({
				id: 3,
				state: "connected",
				local: ["host", "srflx"],
				remote: ["prflx"],
				together: true,
				path: "private",
			}),
		),
		[
			["This device", "local address, public address"],
			["Other device", "address learned during the checks"],
			["Same public address", "yes"],
			["Path", "private network"],
			["State", "connected"],
			["Attempt", "3"],
		],
	);
	assert.deepEqual(facts(attempt({ local: [], remote: [] })), [
		["This device", "none"],
		["Other device", "none"],
		["Same public address", "unknown"],
		["Path", "not chosen yet"],
		["State", "checking"],
		["Attempt", "1"],
	]);
	assert.deepEqual(facts(undefined), []);
});

test("pick shows a connection before a running attempt, and a running attempt before an interruption or a failure", () => {
	const ok = attempt({ id: 1, state: "connected" });
	const trying = attempt({ id: 2, state: "checking" });
	const broken = attempt({ id: 3, state: "disconnected" });
	const failed = attempt({ id: 4, state: "failed" });
	assert.equal(pick([trying, broken, ok, failed]), ok);
	assert.equal(pick([failed, broken, trying]), trying);
	assert.equal(pick([failed, broken]), broken);
	assert.equal(pick([failed]), failed);
	assert.equal(pick([]), undefined);
});

test("pick shows any open attempt before a closed one, and a closed one keeps its state", () => {
	const shut = attempt({ id: 1, state: "connected", open: false });
	const failed = attempt({ id: 2, state: "failed" });
	const old = attempt({ id: 3, state: "failed", open: false });
	assert.equal(pick([shut, failed]), failed);
	assert.equal(pick([old, shut]), shut);
});

test("pick takes the newest attempt when two are in the same state", () => {
	const old = attempt({ id: 1, state: "failed" });
	const late = attempt({ id: 7, state: "failed" });
	assert.equal(pick([late, old]), late);
	assert.equal(pick([old, late]), late);
});

test("a closed connection keeps its path or its failure reason in the explanation", () => {
	assert.match(
		explain(attempt({ state: "connected", path: "private", open: false })),
		/^Connected directly on a private network.*The connection is now closed\.$/,
	);
	assert.match(
		explain(attempt({ state: "failed", local: ["host"], open: false })),
		/This device found no public address/,
	);
	assert.match(
		explain(attempt({ state: "checking", open: false })),
		/^The connection closed before the devices could connect directly\./,
	);
	assert.deepEqual(facts(attempt({ state: "failed", open: false }))[4], [
		"State",
		"failed, closed",
	]);
});

test("follow keeps the last note of each attempt and shows the one that pick chooses", () => {
	const shown: Attempt[] = [];
	const note = follow((item) => shown.push(item));
	const first = attempt({ id: 1, state: "checking" });
	const second = attempt({ id: 2, state: "checking" });
	const linked = attempt({ id: 1, state: "connected", path: "private" });
	const broke = attempt({ id: 2, state: "failed" });
	note(first);
	note(second);
	note(linked);
	note(broke);
	assert.deepEqual(shown, [first, second, linked, linked]);
});

test("the path is unknown when a hidden .local address meets a public one", () => {
	const hidden = at("host", "5509bc37-09e6-4c51-8957-acc09ca7ca41.local");
	const six = at("host", "2a01:799:cd5:1f00::1");
	const four = at("srflx", "51.175.206.135");
	assert.ok(hidden && six && four);
	assert.equal(path(hidden, six), undefined);
	assert.equal(path(four, hidden), undefined);
});
