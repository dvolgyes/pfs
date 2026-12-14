/**
 * The QR scanner: shows the back camera in a video element and reads QR codes with the vendored barcode-detector
 * until one holds a value that `parse` accepts.
 * The page build puts the zxing wasm file in `vendor/`, next to the page.
 */

export type Texts = {
	readonly starting: string;
	readonly unsupported: string;
	readonly refused: string;
	readonly pointing: string;
	readonly foreign: string;
	readonly stopped: (reason: string) => string;
};

export type Options<T> = {
	readonly video: HTMLVideoElement;
	readonly status: HTMLElement;
	readonly parse: (raw: string) => Promise<T | undefined>;
	readonly texts: Texts;
	readonly signal: AbortSignal;
};

/**
 * Scans until a code parses, then stops the camera and gives the parsed value.
 * Gives `undefined` when the signal aborts, when the camera is not available, or when the scanner fails; the status
 * element tells the user why. After a scanner error the camera stays on until the signal aborts.
 */
export async function scan<T>({
	video,
	status,
	parse,
	texts,
	signal,
}: Options<T>): Promise<T | undefined> {
	let stream: MediaStream | undefined;
	const release = () => {
		for (const track of stream?.getTracks() ?? []) track.stop();
		video.srcObject = null;
	};
	signal.addEventListener("abort", release, { once: true });
	status.textContent = texts.starting;
	if (navigator.mediaDevices?.getUserMedia === undefined) {
		status.textContent = texts.unsupported;
		return undefined;
	}
	try {
		stream = await navigator.mediaDevices
			.getUserMedia({ video: { facingMode: "environment" }, audio: false })
			.then(
				(media) => media,
				() => undefined,
			);
		if (stream === undefined) {
			status.textContent = texts.refused;
			return undefined;
		}
		if (signal.aborted) {
			release();
			return undefined;
		}
		video.srcObject = stream;
		await video.play();
		const { BarcodeDetector, prepareZXingModule } = await import(
			"barcode-detector/ponyfill"
		);
		prepareZXingModule({
			overrides: {
				locateFile: (file: string, prefix: string) =>
					file.endsWith(".wasm")
						? new URL(`vendor/${file}`, document.baseURI).href
						: prefix + file,
			},
		});
		const detector = new BarcodeDetector({ formats: ["qr_code"] });
		status.textContent = texts.pointing;
		while (!signal.aborted) {
			for (const { rawValue } of await detector.detect(video)) {
				const value = await parse(rawValue);
				if (signal.aborted) return undefined;
				if (value !== undefined) {
					signal.removeEventListener("abort", release);
					release();
					return value;
				}
				status.textContent = texts.foreign;
			}
			await new Promise((done) => setTimeout(done, 150));
		}
		return undefined;
	} catch (error) {
		status.textContent = texts.stopped(
			error instanceof Error ? error.message : String(error),
		);
		return undefined;
	}
}
