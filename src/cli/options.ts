import {
	type ParseArgsConfig,
	type ParseArgsOptionsConfig,
	parseArgs,
} from "node:util";
import { type Attempt, explain, facts, follow } from "../core/diagnosis.ts";
import { parseRelays, parseStun } from "../p2p/config.ts";
import type { Options } from "../p2p/session.ts";
import { backend, backends } from "./backend.ts";

/** A command line that cannot run; the CLI shows the text with the usage and exits with 2. */
export interface Misuse {
	readonly misuse: string;
}

export type Parsed<T> = T | Misuse;

export function misused(value: unknown): value is Misuse {
	return typeof (value as Misuse | undefined)?.misuse === "string";
}

/** The options that every command accepts: the WebRTC library, the signaling and STUN servers, and the diagnosis. */
export const shared = {
	backend: { type: "string", default: "webrtc-node" },
	relay: { type: "string", multiple: true, default: [] as string[] },
	stun: { type: "string" },
	debug: { type: "boolean", default: false },
} satisfies ParseArgsOptionsConfig;

/** `parseArgs` that returns a Misuse for an unknown option or a missing value instead of an exception. */
export function parse<const C extends ParseArgsConfig>(
	config: C,
): Parsed<ReturnType<typeof parseArgs<C>>> {
	try {
		return parseArgs(config);
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS"))
			return { misuse: (error as Error).message };
		throw error;
	}
}

/** Session options without the ID: the chosen backend is loaded here. */
export async function network(values: {
	backend: string;
	relay: string[];
	stun?: string;
}): Promise<Parsed<Omit<Options, "id" | "role" | "handlers">>> {
	const name = backend(values.backend);
	if (name === undefined)
		return {
			misuse: `--backend must be one of: ${Object.keys(backends).join(", ")}.`,
		};
	const relays = parseRelays(values.relay);
	if (!relays.ok) return { misuse: relays.error };
	const stun = parseStun(values.stun);
	if (!stun.ok) return { misuse: stun.error };
	return {
		relays: relays.value,
		stun: stun.value,
		polyfill: await backends[name](),
	};
}

/**
 * Runs `work` until its outcome; the first SIGINT or SIGTERM calls `stop`, and the exit code then tells which signal
 * ended the run. A second signal exits at once.
 */
export async function interruptible(
	work: { readonly outcome: Promise<{ ok: boolean }> },
	stop: () => unknown,
): Promise<number | undefined> {
	let code: number | undefined;
	const signals = { SIGINT: 130, SIGTERM: 143 } as const;
	const handlers = Object.entries(signals).map(([signal, exit]) => {
		const handler = () => {
			if (code !== undefined) process.exit(code);
			code = exit;
			stop();
		};
		process.on(signal, handler);
		return () => process.off(signal, handler);
	});
	await work.outcome;
	for (const remove of handlers) remove();
	return code;
}

/** A session watch for `--debug`: writes the explanation and the facts of the shown attempt when they change. */
export function debugging(
	write: (text: string) => void,
): (attempt: Attempt) => void {
	let last = "";
	return follow((attempt) => {
		const known = facts(attempt).map(([label, value]) => `${label}: ${value}`);
		const text = `Connection: ${explain(attempt)}\n  ${known.join("; ")}`;
		if (text === last) return;
		last = text;
		write(text);
	});
}
