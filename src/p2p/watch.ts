/**
 * Watches WebRTC connections for the diagnosis: a subclass of the connection class records the candidates of both
 * sides, the ICE state and the chosen pair. It only adds listeners and wraps methods, so Trystero's own `on*` handlers
 * stay in place. A note goes out only for an attempt that the other device answered; addresses never leave the watcher.
 */

import {
	type Attempt,
	type Candidate,
	candidate,
	checked,
	path,
	type State,
	together,
} from "../core/diagnosis.ts";

type Note = (attempt: Attempt) => void;

interface Shape {
	readonly candidate?: unknown;
	readonly type?: unknown;
	readonly address?: unknown;
}

const states: readonly State[] = [
	"new",
	"checking",
	"connected",
	"completed",
	"disconnected",
	"failed",
];

function read(item: Shape | null | undefined): Candidate | undefined {
	if (item === null || item === undefined) return undefined;
	const text = typeof item.candidate === "string" ? item.candidate : "";
	return checked(item.type, item.address) ?? candidate(text);
}

function lines(sdp: string | undefined): Candidate[] {
	return (sdp ?? "")
		.split(/\r?\n/)
		.map(candidate)
		.filter((item) => item !== undefined);
}

function kinds(list: readonly Candidate[]) {
	return [...new Set(list.map((item) => item.kind))];
}

/** The chosen pair from the ICE transport, where the library has it. */
function selected(
	pc: RTCPeerConnection,
): readonly [Candidate, Candidate] | undefined {
	const pair = pc.sctp?.transport?.iceTransport?.getSelectedCandidatePair?.();
	const local = read(pair?.local);
	const remote = read(pair?.remote);
	return local && remote ? [local, remote] : undefined;
}

/** The chosen pair from the statistics, for libraries without the ICE transport. */
async function reported(
	pc: RTCPeerConnection,
): Promise<readonly [Candidate, Candidate] | undefined> {
	if (typeof pc.getStats !== "function") return undefined;
	const all = [...(await pc.getStats()).values()] as Record<string, unknown>[];
	const byId = (id: unknown) => all.find((item) => item.id === id);
	const transport = all.find((item) => item.type === "transport");
	const pair =
		byId(transport?.selectedCandidatePairId) ??
		all.find(
			(item) => item.type === "candidate-pair" && item.selected === true,
		);
	const side = (key: string) => {
		const item = byId(pair?.[key]);
		return checked(item?.candidateType, item?.address ?? item?.ip);
	};
	const local = side("localCandidateId");
	const remote = side("remoteCandidateId");
	return local && remote ? [local, remote] : undefined;
}

/** A connection class like `base` whose instances call `note` when an answered attempt changes. */
export function watched(
	base: typeof RTCPeerConnection,
	note: Note,
): typeof RTCPeerConnection {
	let count = 0;
	return class extends base {
		readonly #id = ++count;
		readonly #local: Candidate[] = [];
		readonly #remote: Candidate[] = [];
		#answered = false;
		#state: State = "new";
		#open = true;
		#pair: readonly [Candidate, Candidate] | undefined;
		#last = "";

		constructor(config?: RTCConfiguration) {
			super(config);
			this.addEventListener("icecandidate", (event) => {
				this.#add(this.#local, read(event.candidate));
			});
			this.addEventListener("iceconnectionstatechange", () => {
				const state = states.find((item) => item === this.iceConnectionState);
				if (state !== undefined && this.#open) this.#move(state);
			});
			this.addEventListener("connectionstatechange", () => {
				if (this.connectionState === "connected") void this.#find();
			});
		}

		override async setRemoteDescription(
			description: RTCSessionDescriptionInit,
		): Promise<void> {
			await super.setRemoteDescription(description);
			this.#remote.push(...lines(description.sdp));
			this.#answered = true;
			this.#tell();
		}

		override async addIceCandidate(
			item?: RTCIceCandidateInit | null,
		): Promise<void> {
			await super.addIceCandidate(item);
			this.#add(this.#remote, read(item));
		}

		override close(): void {
			super.close();
			if (!this.#open) return;
			this.#open = false;
			this.#tell();
		}

		#add(list: Candidate[], item: Candidate | undefined): void {
			if (item === undefined) return;
			list.push(item);
			this.#tell();
		}

		#move(state: State): void {
			if (state === this.#state) return;
			this.#state = state;
			this.#tell();
			if (state === "connected" || state === "completed") void this.#find();
		}

		async #find(): Promise<void> {
			if (this.#pair !== undefined) return;
			const pair =
				selected(this) ?? (await reported(this).catch(() => undefined));
			if (pair === undefined || this.#pair !== undefined) return;
			this.#pair = pair;
			this.#tell();
		}

		#tell(): void {
			if (!this.#answered) return;
			const [mine, theirs] = this.#pair ?? [];
			const shared = together(this.#local, this.#remote);
			const route = mine && theirs ? path(mine, theirs) : undefined;
			const attempt: Attempt = {
				id: this.#id,
				state: this.#state,
				open: this.#open,
				local: kinds(mine ? [...this.#local, mine] : this.#local),
				remote: kinds(theirs ? [...this.#remote, theirs] : this.#remote),
				...(shared === undefined ? {} : { together: shared }),
				...(route === undefined ? {} : { path: route }),
			};
			const text = JSON.stringify(attempt);
			if (text === this.#last) return;
			this.#last = text;
			note(attempt);
		}
	};
}
