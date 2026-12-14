/**
 * Checks for values that arrive from a peer, as JSON: each tells whether a value has one simple shape, so that a
 * protocol validator can build a new object from the fields that it knows.
 */

export type Fields = Readonly<Record<string, unknown>>;

/** The value as a record of its fields, when it is a plain object (not an array, null or a class instance). */
export function fields(value: unknown): Fields | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	return Object.getPrototypeOf(value) === Object.prototype
		? (value as Fields)
		: undefined;
}

/** A safe integer of zero or more. */
export function count(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** A string of at most `max` UTF-16 code units. */
export function text(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length <= max;
}

/** One of the values in `list`. */
export function member<T extends string>(
	list: readonly T[],
	value: unknown,
): value is T {
	return list.some((item) => item === value);
}

/** A new random token: 16 bytes from the platform CSPRNG, as 22 base64url characters. */
export function token(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/** A value in the form that `token` gives. */
export function isToken(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value);
}
