/** A held screen wake lock, as a `WakeLockSentinel` gives it; "release" arrives when it ends for any reason. */
export interface Lock {
	readonly released: boolean;
	release(): Promise<void>;
	addEventListener(type: "release", listener: () => void): void;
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
 * `keep` when it becomes visible and on user input; `keep` asks again only when no lock is held. `changed` hears
 * when a lock for a holder starts and when it ends, so that the page claims a lit screen only while it has one.
 */
export class Awake {
	readonly #port: Port;
	readonly #changed: (held: boolean) => void;
	readonly #holders = new Set<string>();
	#lock: Lock | undefined;
	#held = false;
	#pending: Promise<void> | undefined;

	constructor(port: Port, changed: (held: boolean) => void = () => {}) {
		this.#port = port;
		this.#changed = changed;
	}

	#report(held: boolean): void {
		if (held === this.#held) return;
		this.#held = held;
		this.#changed(held);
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
			this.#report(false);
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
				if (this.#holders.size === 0) return this.keep();
				if (lock === undefined) return;
				lock.addEventListener("release", () => {
					if (this.#lock === lock) this.#report(false);
				});
				this.#report(!lock.released);
			});
		return this.#pending;
	}
}
