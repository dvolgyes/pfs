/**
 * The installable page: the service worker (sw.js), and the install button. Chromium browsers offer an install with a
 * beforeinstallprompt event; the button keeps that event and opens the browser's install dialog on a click. iOS
 * browsers send no such event and install only through Share and "Add to Home Screen", so there the button opens and
 * closes a hint that says so. Other browsers never send the event, so the button stays hidden there.
 */

interface Offer extends Event {
	prompt(): Promise<unknown>;
}

/**
 * Whether a browser runs on iOS or iPadOS, from its user agent and touch points. An iPad that asks for desktop pages
 * reports a Mac, and only its touch points tell it apart; all iOS browsers install the same way.
 */
export function apple(agent: string, touch: number): boolean {
	return (
		/\b(iPhone|iPad|iPod)\b/.test(agent) ||
		(/\bMacintosh\b/.test(agent) && touch > 1)
	);
}

/**
 * Registers the service worker when the page may store site data (`stored`), and sets up the install button and,
 * on iOS outside a home screen app, its hint.
 */
export function installable(
	button: HTMLButtonElement,
	hint: HTMLElement,
	stored: boolean,
): void {
	if (stored && "serviceWorker" in navigator)
		navigator.serviceWorker
			.register("sw.js")
			.catch((error: Error) => console.warn(error.message));
	const alone =
		matchMedia("(display-mode: standalone)").matches ||
		(navigator as { standalone?: boolean }).standalone === true;
	const manual = !alone && apple(navigator.userAgent, navigator.maxTouchPoints);
	const show = (open: boolean) => {
		hint.hidden = !open;
		button.setAttribute("aria-expanded", String(open));
	};
	if (manual) {
		button.hidden = false;
		show(false);
	}
	let offer: Offer | undefined;
	addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		offer = event as Offer;
		button.hidden = false;
	});
	addEventListener("appinstalled", () => {
		offer = undefined;
		button.hidden = true;
		hint.hidden = true;
	});
	button.addEventListener("click", () => {
		if (offer === undefined) {
			if (manual) show(hint.hidden !== false);
			return;
		}
		button.hidden = true;
		void offer.prompt();
		offer = undefined;
	});
}
