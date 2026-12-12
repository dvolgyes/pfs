/** A held screen wake lock, as a `WakeLockSentinel` gives it. */
export interface Lock {
	readonly released: boolean;
	release(): Promise<void>;
}

/** The browser side of the wake lock; tests replace it. */
export interface Port {
	visible(): boolean;
	request(): Promise<Lock | undefined>;
}

/** The screen wake lock of the browser; a browser without one, or one that refuses, gives no lock. */
export const screenLock: Port = {
	visible: () => document.visibilityState === "visible",
	request: () =>
		Promise.resolve()
			.then(() => navigator.wakeLock.request("screen"))
			.catch(() => undefined),
};

/**
 * Keeps the screen on while any holder needs it, so that the device does not sleep during a transfer. A browser
 * drops the lock when the page is hidden, and Safari also drops it after other visibility changes, so the page calls
 * `keep` when it becomes visible and on user input; `keep` asks again only when no lock is held.
 */
export class Awake {
	readonly #port: Port;
	readonly #holders = new Set<string>();
	#lock: Lock | undefined;
	#pending: Promise<void> | undefined;

	constructor(port: Port) {
		this.#port = port;
	}

	need(who: string, on: boolean): Promise<void> {
		if (on) this.#holders.add(who);
		else this.#holders.delete(who);
		return this.keep();
	}

	keep(): Promise<void> {
		if (this.#holders.size === 0) {
			const lock = this.#lock;
			this.#lock = undefined;
			return lock === undefined || lock.released
				? Promise.resolve()
				: lock.release().catch(() => undefined);
		}
		if (this.#pending !== undefined) return this.#pending;
		if (!this.#port.visible()) return Promise.resolve();
		if (this.#lock !== undefined && !this.#lock.released)
			return Promise.resolve();
		this.#pending = this.#port
			.request()
			.catch(() => undefined)
			.then((lock) => {
				this.#pending = undefined;
				this.#lock = lock;
				return this.#holders.size === 0 ? this.keep() : undefined;
			});
		return this.#pending;
	}
}
