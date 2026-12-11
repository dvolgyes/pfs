/**
 * Short QR codes for the page link.
 * The origin and the fragment use alphanumeric mode in upper case, which a URL reader treats like lower case.
 * The path keeps its case in byte mode, so the production link fits version 4 (33 modules) at error level M.
 */
import { qrcodegen } from "../vendor/qrcodegen.ts";

export type Code = qrcodegen.QrCode;

const { QrCode, QrSegment } = qrcodegen;
const encoder = new TextEncoder();
const quiet = 4;

function bytes(text: string): qrcodegen.QrSegment[] {
	return text === ""
		? []
		: [QrSegment.makeBytes(Array.from(encoder.encode(text)))];
}

function mixed(upper: string, original: string): qrcodegen.QrSegment[] {
	return QrSegment.isAlphanumeric(upper)
		? [QrSegment.makeAlphanumeric(upper)]
		: bytes(original);
}

function segments(text: string): qrcodegen.QrSegment[] {
	const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^#]*#)(.*)$/i.exec(text);
	if (match === null) return bytes(text);
	const [, origin = "", middle = "", fragment = ""] = match;
	return [
		...mixed(origin.toUpperCase(), origin),
		...bytes(middle),
		...(fragment === "" ? [] : mixed(fragment, fragment)),
	];
}

/** The smallest QR code at error level M or better for a URL or text. */
export function encode(text: string): Code {
	return QrCode.encodeSegments(segments(text), QrCode.Ecc.MEDIUM);
}

/** Black modules on a bright white background in half blocks, with a four-module quiet zone. */
export function terminal(code: Code): string {
	const dark = (x: number, y: number) => code.getModule(x, y);
	const lines: string[] = [];
	for (let y = -quiet; y < code.size + quiet; y += 2) {
		let line = "";
		for (let x = -quiet; x < code.size + quiet; x++) {
			const top = dark(x, y);
			const bottom = dark(x, y + 1);
			line += top ? (bottom ? "█" : "▀") : bottom ? "▄" : " ";
		}
		lines.push(`\u001b[30;107m${line}\u001b[0m`);
	}
	return lines.join("\n");
}

/** SVG path data with one unit square per dark module, for a viewBox of `0 0 size size`. */
export function path(code: Code): string {
	let data = "";
	for (let y = 0; y < code.size; y++)
		for (let x = 0; x < code.size; x++)
			if (code.getModule(x, y)) data += `M${x} ${y}h1v1h-1z`;
	return data;
}
