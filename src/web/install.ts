/**
 * The installable page: the service worker (sw.js), and the install button. Chromium browsers offer an install with a
 * beforeinstallprompt event; the button keeps that event and opens the browser's install dialog on a click. Other
 * browsers never send the event, so the button stays hidden there; on iOS, Share and "Add to Home Screen" install the
 * page from its manifest.
 */

interface Offer extends Event {
	prompt(): Promise<unknown>;
}

/** Registers the service worker when the page may store site data (`stored`), and sets up the install button. */
export function installable(button: HTMLButtonElement, stored: boolean): void {
	if (stored && "serviceWorker" in navigator)
		navigator.serviceWorker
			.register("sw.js")
			.catch((error: Error) => console.warn(error.message));
	let offer: Offer | undefined;
	addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		offer = event as Offer;
		button.hidden = false;
	});
	addEventListener("appinstalled", () => {
		offer = undefined;
		button.hidden = true;
	});
	button.addEventListener("click", () => {
		button.hidden = true;
		void offer?.prompt();
		offer = undefined;
	});
}
