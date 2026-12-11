import type { Fault } from "../core/transfer.ts";

const known: Readonly<Record<string, string>> = {
	ENOSPC: "the disk is full",
	EDQUOT: "the disk quota is used up",
	EACCES: "permission denied",
	EPERM: "the operation is not permitted",
	EROFS: "the file system is read-only",
	EIO: "an input/output error occurred",
	ENOENT: "the file or folder does not exist",
	EEXIST: "a file with this name already exists",
	EISDIR: "it is a folder",
	EMFILE: "too many files are open",
};

/** A failed file system call: the system error code, and a text that names no path. */
export interface Failure extends Fault {
	readonly code: string;
}

/**
 * Runs one file system call and turns its failure into a Failure: `what` names the step, and the text names no path,
 * because a receiver's fault text also goes to the sender. Errors without a system error code are not file
 * system failures and pass on.
 */
export async function attempt<T>(
	what: string,
	call: () => Promise<T>,
): Promise<T | Failure> {
	try {
		return await call();
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		if (!(error instanceof Error) || typeof code !== "string") throw error;
		return { code, error: `${what} failed: ${known[code] ?? code}.` };
	}
}

export function failed(value: unknown): value is Failure {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { code?: unknown }).code === "string" &&
		typeof (value as { error?: unknown }).error === "string"
	);
}
