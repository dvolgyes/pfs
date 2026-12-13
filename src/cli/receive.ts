import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fromPhrase, understand } from "../core/id.ts";
import { fetch, type Shown } from "../p2p/receiver.ts";
import { attempt, failed } from "./fault.ts";
import { native } from "./hash.ts";
import {
	debugging,
	interruptible,
	type Misuse,
	misused,
	network,
	type Parsed,
	parse,
	shared,
} from "./options.ts";
import { store } from "./sink.ts";
import { ask, report, size } from "./term.ts";

/** The room ID from a code, a link or a phrase; the words of a phrase go to stderr so the user can check them. */
async function room(text: string): Promise<Parsed<string>> {
	const entry = await understand(text);
	if (entry.kind === "empty")
		return { misuse: "Give the code, the link or the words." };
	if (entry.kind === "error") return { misuse: entry.error };
	if (entry.kind === "code") return entry.id;
	process.stderr.write(`Words: ${entry.words.join(" ")}\n`);
	const found = await fromPhrase(entry.words.join(" "));
	return found.ok ? found.id : { misuse: found.error };
}

function limit(text: string | undefined): Parsed<number | undefined> {
	if (text === undefined) return undefined;
	const bytes = Number(text);
	return /^\d+$/.test(text) && Number.isSafeInteger(bytes)
		? bytes
		: { misuse: "--max-bytes must be a whole number of bytes." };
}

function describe(offer: Shown): string {
	const note =
		offer.message === undefined
			? ""
			: `, with the message "${offer.message}" (not verified)`;
	return `"${offer.name}", ${size(offer.bytes)}${note}`;
}

/**
 * `receive CODE|LINK|WORDS`: asks before it accepts, stores the file in the output folder, and writes its path to
 * stdout. Returns the exit code, or a Misuse.
 */
export async function receive(args: string[]): Promise<number | Misuse> {
	const parsed = parse({
		args,
		allowPositionals: true,
		options: {
			...shared,
			output: { type: "string", short: "o", default: "." },
			yes: { type: "boolean", default: false },
			"max-bytes": { type: "string" },
		},
	});
	if (misused(parsed)) return parsed;
	const { values, positionals } = parsed;
	if (positionals.length !== 1)
		return { misuse: "Give one code, link or phrase; quote a phrase." };
	const most = limit(values["max-bytes"]);
	if (misused(most)) return most;
	if (values.yes && most === undefined)
		return {
			misuse: "--yes needs --max-bytes, so that no peer can fill the disk.",
		};
	const dir = resolve(values.output);
	const folder = await attempt("Opening the output folder", () => stat(dir));
	if (failed(folder) || !folder.isDirectory())
		return { misuse: `The output folder does not exist: ${dir}` };
	const join = await network(values);
	if (misused(join)) return join;
	const id = await room(positionals[0] ?? "");
	if (misused(id)) return id;
	const stderr = report(process.stderr);
	stderr.status("Looking for the sender.");
	const fetching = await fetch({
		join: {
			...join,
			id,
			...(values.debug ? { watch: debugging(stderr.problem) } : {}),
		},
		report: stderr,
		async decide(offer) {
			if (most !== undefined && offer.bytes > most) {
				stderr.problem(
					`Refused ${describe(offer)}: it is larger than --max-bytes.`,
				);
				return false;
			}
			if (values.yes) {
				stderr.status(`Accepted ${describe(offer)}.`);
				return true;
			}
			return ask(`Accept ${describe(offer)}?`);
		},
		create: (offer) => store(dir, offer.name),
		hash: native,
	});
	const signal = await interruptible(fetching, () =>
		fetching.cancel("The receiver stopped the transfer."),
	);
	const outcome = await fetching.outcome;
	if (outcome.ok) {
		stderr.status("Received. Hash verified.");
		process.stdout.write(`${outcome.saved}\n`);
	} else stderr.problem(outcome.error);
	return signal ?? (outcome.ok ? 0 : 1);
}
