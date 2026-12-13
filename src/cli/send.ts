import { create, fromPhrase, group, link, sizes } from "../core/id.ts";
import { check } from "../core/name.ts";
import { maxWords, minWords, create as phrase } from "../core/phrase.ts";
import { limits } from "../core/protocol.ts";
import { encode, terminal } from "../core/qr.ts";
import { shown } from "../core/text.ts";
import { serve } from "../p2p/sender.ts";
import { failed } from "./fault.ts";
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
import { source } from "./source.ts";
import { report } from "./term.ts";

export const page = "https://dvolgyes.github.io/pfs/";

/** A new room: the text the user passes on, and the room ID. */
async function room(values: {
	bits?: string;
	words?: string;
}): Promise<Parsed<{ text: string; id: string }>> {
	if (values.bits !== undefined && values.words !== undefined)
		return { misuse: "Give --bits or --words, not both." };
	if (values.words !== undefined) {
		const count = Number(values.words);
		if (!/^\d+$/.test(values.words) || count < minWords || count > maxWords)
			return {
				misuse: `--words must be a number from ${minWords} to ${maxWords}.`,
			};
		const text = phrase(count);
		const found = await fromPhrase(text);
		if (!found.ok) throw new Error(`a new phrase did not read: ${found.error}`);
		return { text, id: found.id };
	}
	const bits = sizes.find((size) => String(size) === (values.bits ?? "128"));
	if (bits === undefined)
		return { misuse: `--bits must be one of: ${sizes.join(", ")}.` };
	const id = await create(bits);
	return { text: group(id), id };
}

/**
 * `send PATH`: offers one file and writes the code and the link to stdout; the QR code, progress and problems go
 * to stderr. Returns the exit code, or a Misuse.
 */
export async function send(args: string[]): Promise<number | Misuse> {
	const parsed = parse({
		args,
		allowPositionals: true,
		options: {
			...shared,
			bits: { type: "string" },
			words: { type: "string" },
			message: { type: "string" },
		},
	});
	if (misused(parsed)) return parsed;
	const { values, positionals } = parsed;
	if (positionals.length !== 1)
		return { misuse: "Give exactly one file to send." };
	const message = values.message;
	if (
		message !== undefined &&
		(message === "" ||
			message.length > limits.message ||
			shown(message, limits.message) !== message)
	)
		return {
			misuse: `--message must be 1 to ${limits.message} characters without control characters.`,
		};
	const join = await network(values);
	if (misused(join)) return join;
	const made = await room(values);
	if (misused(made)) return made;
	const file = await source(positionals[0] ?? "");
	if (failed(file)) {
		process.stderr.write(`${file.error}\n`);
		return file.code === "EISDIR" ? 2 : 1;
	}
	const named = check(file.name);
	if (!named.ok) {
		await file.close();
		return { misuse: named.error };
	}
	const url = link(page, made.id);
	process.stdout.write(`${made.text}\n${url}\n`);
	if (process.stderr.isTTY) process.stderr.write(`${terminal(encode(url))}\n`);
	const stderr = report(process.stderr);
	stderr.status("Waiting for the receiver.");
	const serving = await serve({
		join: {
			...join,
			id: made.id,
			...(values.debug ? { watch: debugging(stderr.problem) } : {}),
		},
		file: { ...file, name: named.name },
		hash: native,
		...(message === undefined ? {} : { message: () => message }),
		report: stderr,
	});
	const signal = await interruptible(serving, () =>
		serving.cancel("The sender stopped the transfer."),
	);
	const outcome = await serving.outcome;
	await file.close();
	if (outcome.ok) stderr.status("Sent. Hash verified by the receiver.");
	else stderr.problem(outcome.error);
	return signal ?? (outcome.ok ? 0 : 1);
}
