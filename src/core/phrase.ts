/**
 * Phrases of BIP39 words (ADR 0002): creation, and a reader that tolerates typos, punctuation and missing or extra
 * separators, so that a phrase heard over the phone still gives the same words.
 */

import { words } from "./words.ts";

export type Read =
	| { readonly ok: true; readonly words: readonly string[] }
	| { readonly ok: false; readonly error: string };

/** The fewest words in a phrase: 42.8 bits, about 62.8 bits of search work with the two slow derivations. */
export const minWords = 4;
export const maxWords = 24;

const maxLetters = maxWords * 10;
const typo = 2;
const boundary = 1;

type Reading = { readonly cost: number; readonly words: readonly number[] };

/** A new phrase of `count` words, each drawn uniformly from the list by rejection of 11-bit values past its end. */
export function create(count = minWords): string {
	if (!Number.isInteger(count) || count < minWords || count > maxWords)
		throw new RangeError(
			`a phrase has ${minWords} to ${maxWords} words, not ${count}`,
		);
	const picked: string[] = [];
	while (picked.length < count)
		for (const value of crypto.getRandomValues(new Uint16Array(count))) {
			const word = words[value & 2047];
			if (word !== undefined && picked.length < count) picked.push(word);
		}
	return picked.join(" ");
}

function split(text: string): { letters: string; breaks: boolean[] } {
	const plain = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
	let letters = "";
	const breaks = [true];
	for (const char of plain) {
		if (char >= "a" && char <= "z") {
			letters += char;
			breaks[letters.length] = false;
		} else breaks[letters.length] = true;
	}
	breaks[letters.length] = true;
	return { letters, breaks };
}

/**
 * Edit distances with adjacent swaps (optimal string alignment) from `word` to each prefix of `letters` at `start`,
 * up to `limit` letters longer than the word. Returns no distances once two rows in a row exceed `limit`, because
 * no later row can then fall to `limit` or below.
 */
function distances(
	word: string,
	letters: string,
	start: number,
	limit: number,
): number[] {
	const width = Math.min(word.length + limit, letters.length - start) + 1;
	let before: number[] = [];
	let row = Array.from({ length: width }, (_, j) => j);
	let low = 0;
	let lower = 0;
	for (let i = 1; i <= word.length; i++) {
		if (low > limit && lower > limit) return [];
		lower = low;
		low = i;
		const next = [i];
		for (let j = 1; j < width; j++) {
			const same = word[i - 1] === letters[start + j - 1];
			let value = Math.min(
				(row[j] ?? 0) + 1,
				(next[j - 1] ?? 0) + 1,
				(row[j - 1] ?? 0) + (same ? 0 : 1),
			);
			if (
				i > 1 &&
				j > 1 &&
				word[i - 1] === letters[start + j - 2] &&
				word[i - 2] === letters[start + j - 1]
			)
				value = Math.min(value, (before[j - 2] ?? 0) + 1);
			next[j] = value;
			low = Math.min(low, value);
		}
		before = row;
		row = next;
	}
	return row;
}

/**
 * Keeps the two cheapest different word sequences that end at one letter position: enough to find the two cheapest
 * different readings of the whole text.
 */
function merge(best: Reading[][], end: number, reading: Reading): void {
	const kept = best[end] ?? [];
	const key = reading.words.join(",");
	const same = kept.find((other) => other.words.join(",") === key);
	if (same !== undefined && same.cost <= reading.cost) return;
	best[end] = [...kept.filter((other) => other !== same), reading]
		.sort((a, b) => a.cost - b.cost)
		.slice(0, 2);
}

/**
 * The list words in typed text: the reading with the lowest cost, where a typo costs 2 and a word boundary without a
 * separator, or a separator inside a word, costs 1. A word may have one typo, or two if it has more than 4 letters.
 * The reading is refused when another reading costs less than one more typo, because a wrong guess gives another
 * room without an error.
 */
export function read(text: string): Read {
	const { letters, breaks } = split(text);
	if (letters.length === 0)
		return { ok: false, error: "The phrase has no words." };
	if (letters.length > maxLetters)
		return { ok: false, error: "The phrase is too long." };
	const inside = [0];
	for (let index = 1; index <= letters.length; index++)
		inside[index] = (inside[index - 1] ?? 0) + (breaks[index] ? 1 : 0);
	const best: Reading[][] = [[{ cost: 0, words: [] }]];
	for (let start = 0; start < letters.length; start++) {
		const here = best[start];
		if (here === undefined) continue;
		const entry = breaks[start] ? 0 : boundary;
		words.forEach((word, index) => {
			const limit = word.length <= 4 ? 1 : 2;
			const row = distances(word, letters, start, limit);
			for (
				let length = Math.max(1, word.length - limit);
				length < row.length;
				length++
			) {
				const distance = row[length] ?? limit + 1;
				if (distance > limit) continue;
				const end = start + length;
				const crossed =
					boundary * ((inside[end - 1] ?? 0) - (inside[start] ?? 0));
				const cost = entry + typo * distance + crossed;
				for (const reading of here)
					merge(best, end, {
						cost: reading.cost + cost,
						words: [...reading.words, index],
					});
			}
		});
	}
	const [first, second] = best[letters.length] ?? [];
	if (first === undefined) {
		const reached = best.findLastIndex((entry) => entry !== undefined);
		const known = (best[reached]?.[0]?.words ?? []).map((i) => words[i]);
		return {
			ok: false,
			error:
				known.length === 0
					? "The phrase does not start with a list word."
					: `After "${known.join(" ")}" the letters match no list word.`,
		};
	}
	if (second !== undefined && second.cost - first.cost < typo)
		return {
			ok: false,
			error:
				"The phrase can be read in more than one way; check the spelling and put spaces between the words.",
		};
	const found = first.words.map((index) => words[index] ?? "");
	if (found.length < minWords)
		return {
			ok: false,
			error: `The phrase has ${found.length} words; it needs at least ${minWords}.`,
		};
	if (found.length > maxWords)
		return {
			ok: false,
			error: `The phrase has ${found.length} words; it can have at most ${maxWords}.`,
		};
	return { ok: true, words: found };
}
