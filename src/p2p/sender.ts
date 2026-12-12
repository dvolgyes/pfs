import { chain, type Hash, sha256 } from "../core/digest.ts";
import { type Control, limits, transferValue } from "../core/protocol.ts";
import { shown } from "../core/text.ts";
import {
	chainTo,
	flow as defaults,
	type Flow,
	type Sent,
	type Source,
	send,
} from "../core/transfer.ts";
import { type Options, open, type Peer, type Session } from "./session.ts";
import { type Line, wire } from "./wire.ts";

/** What the user sees while a transfer runs; the texts are ready to show. */
export interface Report {
	readonly status: (text: string) => void;
	/** Bytes the other side has stored, of `total`. */
	readonly progress: (stored: number, total: number) => void;
	readonly problem: (text: string) => void;
}

export interface Offered extends Source {
	readonly name: string;
	readonly bytes: number;
	/** Whether the file still has the size and modification time it had when it was offered. */
	unchanged(): Promise<boolean>;
}

export type Outcome =
	| { readonly ok: true }
	| { readonly ok: false; readonly error: string };

export interface Serving {
	readonly join: Omit<Options, "role" | "handlers">;
	readonly file: Offered;
	/** The SHA-256 for the chained digest; `crypto.subtle` when absent. */
	readonly hash?: Hash;
	/** The sender's message, read when a receiver joins, so that the page can take it until then. */
	readonly message?: () => string | undefined;
	readonly report: Report;
	/** How long a transfer waits for its receiver after a lost connection, in milliseconds. */
	readonly pause?: number;
	readonly flow?: Flow;
}

export interface Serve {
	readonly outcome: Promise<Outcome>;
	/** Stops the transfer, tells the receiver why, and leaves the room. */
	readonly cancel: (reason: string) => Promise<Outcome>;
}

export const pause = 5 * 60_000;

type Phase = "waiting" | "offered" | "sending" | "paused" | "finished";

/**
 * Offers one file in the room and sends it to the first receiver that accepts. After a lost connection the
 * transfer waits `pause` ms for that receiver; it continues only for a `resume` with the transfer value of the first
 * offer, a count no higher than the bytes sent, and a source that has not changed.
 */
export async function serve(options: Serving): Promise<Serve> {
	const { file, report } = options;
	const flow = options.flow ?? defaults;
	let phase: Phase = "waiting";
	let transfer = transferValue();
	let sent = 0;
	let current: { peer: Peer; line: Line } | undefined;
	let task: { line: Line; done: Promise<unknown> } | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let resolve: (outcome: Outcome) => void = () => {};
	const outcome = new Promise<Outcome>((done) => {
		resolve = done;
	});
	let session: Session | undefined;

	const finish = async (result: Outcome) => {
		if (phase === "finished") return;
		phase = "finished";
		clearTimeout(timer);
		await session?.leave();
		current?.line.end();
		resolve(result);
	};
	const abort = async (reason: string) => {
		await current?.peer.send({ type: "abort", reason }).catch(() => {});
		return finish({ ok: false, error: reason });
	};
	const pauseText = () => `${Math.round((options.pause ?? pause) / 1000)} s`;
	const paused = (result: Sent & { type: "closed" }) => {
		phase = "paused";
		sent = result.sent;
		report.status(
			`The connection was lost after ${result.acked} stored bytes; waiting ${pauseText()} for the receiver.`,
		);
		timer = setTimeout(
			() =>
				void finish({
					ok: false,
					error: `The receiver did not come back within ${pauseText()}.`,
				}),
			options.pause ?? pause,
		);
	};
	const start = (from: number): Promise<unknown> => {
		const line = current?.line;
		if (!line) return Promise.resolve();
		phase = "sending";
		clearTimeout(timer);
		task = { line, done: run(line, from) };
		return task.done;
	};
	const run = async (line: Line, from: number) => {
		if (!(await file.unchanged()))
			return abort("The file changed after the offer.");
		const digest =
			from === 0
				? chain(options.hash ?? sha256)
				: await chainTo(file, from, options.hash ?? sha256);
		if ("error" in digest) return abort(digest.error);
		if (!(await line.open)) {
			if (phase === "sending") paused({ type: "closed", sent, acked: from });
			return;
		}
		report.status(from === 0 ? "Sending." : `Resuming at byte ${from}.`);
		const result = await send(line, {
			source: file,
			bytes: file.bytes,
			from,
			chain: digest,
			flow,
			progress: (count) => report.progress(count.acked, file.bytes),
		});
		if (phase !== "sending") return;
		if (result.type === "closed") return paused(result);
		if (result.type === "failed") return abort(result.reason);
		if (result.complete && result.digestMatch === true) {
			report.progress(file.bytes, file.bytes);
			return finish({ ok: true });
		}
		if (result.complete) return abort("The receiver did not check the hash.");
		return finish({
			ok: false,
			error:
				result.digestMatch === false
					? "The receiver's digest did not match; it deleted its copy."
					: "The receiver stored a different number of bytes; it deleted its copy.",
		});
	};
	const resume = async (message: Control & { type: "resume" }) => {
		if (message.transfer !== transfer)
			return abort("The resume does not name this transfer.");
		if (message.bytes > sent)
			return abort(
				`The resume asks for byte ${message.bytes}, but only ${sent} were sent.`,
			);
		return start(message.bytes);
	};
	const control = async (peer: Peer, message: Control): Promise<void> => {
		if (phase === "finished" || peer !== current?.peer) return;
		if (phase === "sending" && task?.line !== current.line) {
			await task?.done;
			return control(peer, message);
		}
		if (message.type === "abort")
			return void finish({
				ok: false,
				error: `The receiver stopped: ${shown(message.reason, limits.reason)}`,
			});
		if (message.type === "refuse")
			return void finish({
				ok: false,
				error: "The receiver refused the file.",
			});
		if (message.type === "accept" && phase === "offered") return void start(0);
		if (message.type === "accept" && phase === "paused")
			return void peer
				.send({
					type: "abort",
					reason:
						"The sender waits for the receiver of an interrupted transfer.",
				})
				.catch(() => {});
		if (message.type === "resume" && phase === "paused")
			return void resume(message);
		return void abort(`The receiver sent an unexpected ${message.type}.`);
	};

	session = await open({
		...options.join,
		role: "sender",
		handlers: {
			paired: (peer) => {
				if (phase === "finished") return;
				current?.line.end();
				current = { peer, line: wire(peer.connection, flow) };
				const first = phase === "waiting";
				if (first) phase = "offered";
				report.status(
					first
						? "A receiver joined; waiting for its answer."
						: "A receiver joined; waiting for it to resume.",
				);
				const message = options.message?.();
				peer
					.send({
						type: "offer",
						name: file.name,
						bytes: file.bytes,
						digest: true,
						...(first ? { transfer } : {}),
						...(message === undefined ? {} : { message }),
					})
					.catch(() => {});
			},
			lost: (peer) => {
				if (peer !== current?.peer) return;
				current.line.end();
				current = undefined;
				if (phase === "offered") {
					phase = "waiting";
					transfer = transferValue();
					report.status("The receiver left before it answered; waiting.");
				}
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
