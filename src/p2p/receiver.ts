import { type Chain, chain, type Hash, sha256 } from "../core/digest.ts";
import { check } from "../core/name.ts";
import { type Control, limits, type Offer } from "../core/protocol.ts";
import { shown } from "../core/text.ts";
import {
	flow as defaults,
	type Fault,
	type Flow,
	type Received,
	receive,
	type Sink,
} from "../core/transfer.ts";
import type { Report, Outcome as Sent } from "./sender.ts";
import { pause } from "./sender.ts";
import { type Options, open, type Peer, type Session } from "./session.ts";
import { type Line, wire } from "./wire.ts";

/**
 * A file being received: the stored bytes stay hidden under a temporary name until `commit`. Fault texts go to the
 * sender too, so they name no local path.
 */
export interface Store extends Sink {
	/** Cuts the stored bytes to `bytes`, before a resume. */
	truncate(bytes: number): Promise<Fault | undefined>;
	/** Gives the file its final name, without replacing an existing file, and returns where it is. */
	commit(): Promise<{ readonly saved: string } | Fault>;
	/** Deletes the stored bytes. */
	discard(): Promise<Fault | undefined>;
}

/** The offer as the user sees it: the name has passed the name rule and `message` is safe to show. */
export interface Shown {
	readonly name: string;
	readonly bytes: number;
	readonly digest: boolean;
	readonly message?: string;
}

export type Outcome =
	| { readonly ok: true; readonly saved: string }
	| (Sent & { readonly ok: false });

export interface Fetching {
	readonly join: Omit<Options, "role" | "handlers">;
	readonly report: Report;
	/** Asks the user; true accepts the file. */
	readonly decide: (offer: Shown) => Promise<boolean>;
	/** Creates the temporary file for an accepted offer. */
	readonly create: (offer: Shown) => Promise<Store | Fault>;
	/** How long a transfer waits for its sender after a lost connection, in milliseconds. */
	readonly pause?: number;
	/** How long the receiver waits after `done` for the sender to close, in milliseconds. */
	readonly linger?: number;
	readonly flow?: Flow;
	/** The SHA-256 for the chained digest; `crypto.subtle` when absent. */
	readonly hash?: Hash;
}

export interface Fetch {
	readonly outcome: Promise<Outcome>;
	/** Stops the transfer, tells the sender why, deletes the stored bytes, and leaves the room. */
	readonly cancel: (reason: string) => Promise<Outcome>;
}

type Phase = "waiting" | "deciding" | "receiving" | "paused" | "finished";

interface Held {
	readonly offer: Offer;
	readonly transfer: string;
	readonly store: Store;
	readonly chain?: Chain;
	stored: number;
	running?: Promise<Received>;
	settling?: Promise<void>;
	line?: Line;
}

/**
 * Receives one file from the room. A chunk before the accept, and every violation of the data path, ends the
 * transfer. After a lost connection the transfer waits `pause` ms; when the sender offers the same file again, the
 * receiver resumes with its stored count.
 */
export async function fetch(options: Fetching): Promise<Fetch> {
	const { report } = options;
	const flow = options.flow ?? defaults;
	let phase: Phase = "waiting";
	let held: Held | undefined;
	let current: { peer: Peer; line: Line } | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let resolve: (outcome: Outcome) => void = () => {};
	const outcome = new Promise<Outcome>((done) => {
		resolve = done;
	});
	let session: Session | undefined;
	const waitText = `${Math.round((options.pause ?? pause) / 1000)} s`;

	const finish = async (result: Outcome) => {
		if (phase === "finished") return;
		phase = "finished";
		clearTimeout(timer);
		await session?.leave();
		current?.line.end();
		if (held) {
			await held.running;
			const fault = result.ok ? undefined : await held.store.discard();
			if (fault) report.problem(fault.error);
		}
		resolve(result);
	};
	const abort = async (reason: string) => {
		await current?.peer.send({ type: "abort", reason }).catch(() => {});
		return finish({ ok: false, error: reason });
	};
	const guard = (line: Line) =>
		line.listen({
			message: () =>
				void abort(
					"The sender sent file bytes before the transfer was accepted.",
				),
			low: () => {},
			close: () => {},
		});
	const settled = async (state: Held, result: Received) => {
		if (phase !== "receiving") return;
		if (result.type === "failed") return abort(result.reason);
		if (result.type === "closed") {
			phase = "paused";
			state.stored = result.stored;
			report.status(
				`The connection was lost after ${result.stored} stored bytes; waiting ${waitText} for the sender.`,
			);
			timer = setTimeout(
				() =>
					void finish({
						ok: false,
						error: `The sender did not come back within ${waitText}.`,
					}),
				options.pause ?? pause,
			);
			return;
		}
		if (!result.complete)
			return finish({
				ok: false,
				error:
					result.digestMatch === false
						? "The digest did not match; the copy was deleted."
						: "The byte count did not match the offer; the copy was deleted.",
			});
		const committed = await state.store.commit();
		if ("error" in committed) {
			held = undefined;
			return finish({ ok: false, error: committed.error });
		}
		const { saved } = committed;
		report.progress(state.offer.bytes, state.offer.bytes);
		report.status("Stored; waiting for the sender to close.");
		const line = current?.line;
		if (line) {
			const closed = new Promise<void>((done) =>
				line.listen({ message: () => {}, low: () => {}, close: done }),
			);
			await Promise.race([
				closed,
				new Promise((done) => setTimeout(done, options.linger ?? 10_000)),
			]);
		}
		held = undefined;
		return finish({ ok: true, saved });
	};
	const run = (state: Held, line: Line, message: Control) => {
		phase = "receiving";
		clearTimeout(timer);
		const running = receive(line, {
			sink: state.store,
			bytes: state.offer.bytes,
			from: state.stored,
			...(state.chain ? { chain: state.chain } : {}),
			flow,
			progress: (stored) => report.progress(stored, state.offer.bytes),
		});
		state.running = running;
		state.line = line;
		state.settling = running.then((result) => settled(state, result));
		current?.peer.send(message).catch(() => {});
	};
	const offered = async (peer: Peer, offer: Offer) => {
		const named = check(offer.name);
		if (!named.ok) return abort(`The offered name was refused. ${named.error}`);
		if (offer.transfer === undefined)
			return finish({
				ok: false,
				error: "The sender waits to resume a transfer to another receiver.",
			});
		const view: Shown = {
			name: named.name,
			bytes: offer.bytes,
			digest: offer.digest,
			...(offer.message === undefined
				? {}
				: { message: shown(offer.message, limits.message) }),
		};
		phase = "deciding";
		const yes = await options.decide(view);
		if (phase !== "deciding" || peer !== current?.peer) return;
		if (!yes) {
			await peer.send({ type: "refuse" }).catch(() => {});
			return finish({ ok: false, error: "The file was refused." });
		}
		const store = await options.create(view);
		if ("error" in store) return abort(store.error);
		const state: Held = {
			offer: { ...offer, name: named.name },
			transfer: offer.transfer,
			store,
			...(offer.digest ? { chain: chain(options.hash ?? sha256) } : {}),
			stored: 0,
		};
		held = state;
		if (phase !== "deciding" || peer !== current?.peer)
			return finish({ ok: false, error: "The sender left." });
		report.status("Receiving.");
		run(state, current.line, { type: "accept" });
	};
	const again = async (offer: Offer) => {
		const state = held;
		if (!state || !current) return;
		const same =
			check(offer.name).ok &&
			offer.name.normalize("NFC") === state.offer.name &&
			offer.bytes === state.offer.bytes &&
			offer.digest === state.offer.digest;
		if (!same)
			return abort(
				"The sender offered a different file after the lost connection.",
			);
		const fault = await state.store.truncate(state.stored);
		if (fault) return abort(fault.error);
		report.status(`Resuming at byte ${state.stored}.`);
		run(state, current.line, {
			type: "resume",
			transfer: state.transfer,
			bytes: state.stored,
		});
	};
	const control = async (peer: Peer, message: Control): Promise<void> => {
		if (phase === "finished" || peer !== current?.peer) return;
		if (phase === "receiving" && held?.line !== current.line) {
			await held?.settling;
			return control(peer, message);
		}
		if (message.type === "abort")
			return void finish({
				ok: false,
				error: `The sender stopped: ${shown(message.reason, limits.reason)}`,
			});
		if (message.type === "offer" && phase === "waiting")
			return void offered(peer, message);
		if (message.type === "offer" && phase === "paused")
			return void again(message);
		return void abort(`The sender sent an unexpected ${message.type}.`);
	};

	session = await open({
		...options.join,
		role: "receiver",
		handlers: {
			paired: (peer) => {
				if (phase === "finished") return;
				current?.line.end();
				const line = wire(peer.connection, flow);
				guard(line);
				current = { peer, line };
				report.status("Connected to the sender.");
			},
			lost: (peer) => {
				if (peer !== current?.peer) return;
				current.line.end();
				current = undefined;
				if (phase === "deciding")
					void finish({ ok: false, error: "The sender left." });
			},
			control: (peer, message) => void control(peer, message),
			problem: report.problem,
		},
	});
	return {
		outcome,
		cancel: async (reason) => {
			await abort(reason);
			return outcome;
		},
	};
}
