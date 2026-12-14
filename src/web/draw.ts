import { encode, path } from "../core/qr.ts";

/** Draws `text` as a QR code into `svg`, which holds one path, with a quiet zone of four modules. */
export function draw(svg: Element, text: string): void {
	const code = encode(text);
	svg.setAttribute("viewBox", `-4 -4 ${code.size + 8} ${code.size + 8}`);
	svg.querySelector("path")?.setAttribute("d", path(code));
}
