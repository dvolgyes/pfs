/**
 * The file name rule for both sides (PLAN.md, "Receive"): a single NFC segment of allowed characters that a peer
 * cannot use to choose a folder, to hide the file, to pass a shell option, or to name a Windows device.
 * The sender checks its name before the offer and the receiver checks the offered name before it shows it.
 */

export type Checked =
	| { readonly ok: true; readonly name: string }
	| { readonly ok: false; readonly error: string };

/** The most UTF-8 bytes in a name, so that `NAME.part` fits the common 255-byte limit. */
export const maxBytes = 250;

const allowed = /^[\p{L}\p{M}\p{N} ._+()[\],@#%&=!~'—–-]+$/u;
const device = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function refuse(error: string): Checked {
	return { ok: false, error };
}

export function check(text: string): Checked {
	const name = text.normalize("NFC");
	if (!allowed.test(name))
		return refuse(
			"The file name is empty or has characters that are not allowed, such as / \\ : * ? or control characters.",
		);
	if (/^[.\- ]/.test(name))
		return refuse(
			"The file name must not start with a dot, a hyphen or a space.",
		);
	if (/[. ]$/.test(name))
		return refuse("The file name must not end with a dot or a space.");
	if (device.test(name))
		return refuse("The file name is a reserved Windows device name.");
	if (new TextEncoder().encode(name).length > maxBytes)
		return refuse(`The file name is longer than ${maxBytes} bytes.`);
	return { ok: true, name };
}
