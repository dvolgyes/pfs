/**
 * The page: screens to send, receive and scan, the saved choices, and the link fragment.
 * Peer and user text reaches the page only through textContent and attributes. The flow screens show the parts of
 * their current stage (data-stage) through CSS.
 */

import {
	create,
	type Entry,
	fromLink,
	fromPhrase,
	group,
	link,
	sizes,
	understand,
} from "../core/id.ts";
import { check } from "../core/name.ts";
import { create as phrase } from "../core/phrase.ts";
import { limits } from "../core/protocol.ts";
import { encode, path } from "../core/qr.ts";
import { defaults, stun } from "../p2p/config.ts";
import { type Fetch, fetch, type Shown as Offer } from "../p2p/receiver.ts";
import { type Serve, serve } from "../p2p/sender.ts";
import { Awake, screenLock } from "./awake.ts";
import { details } from "./debug.ts";
import { offered } from "./files.ts";
import { help } from "./help.ts";
import { installable } from "./install.ts";
import { choose, follow, keep, key, storage } from "./prefs.ts";
import { report, reset, type View as Shown, size } from "./progress.ts";
import {
	cap,
	chosen,
	held,
	type Picker,
	type Place,
	type Staged,
	shelf,
	shelved,
	space,
	staged,
	sweep,
	where,
} from "./save.ts";

type View = "home" | "send" | "scan" | "connect";
type Flow = "send" | "connect";
type Stage = "waiting" | "looking" | "deciding" | "moving" | "done" | "failed";

const views: readonly View[] = ["home", "send", "scan", "connect"];

const titles: Record<Flow, Partial<Record<Stage, string>>> = {
	send: {
		waiting: "Waiting for receiver",
		moving: "Sending file",
		done: "File sent",
		failed: "File not sent",
	},
	connect: {
		looking: "Looking for the sender",
		deciding: "Accept this file?",
		moving: "Receiving file",
		done: "File received",
		failed: "File not received",
	},
};

function byId<T extends HTMLElement>(id: string): T {
	const node = document.getElementById(id);
	if (node === null) throw new Error(`The page has no element #${id}.`);
	return node as T;
}

function isView(value: unknown): value is View {
	return views.includes(value as View);
}

function fill(list: HTMLOListElement, words?: readonly string[]): void {
	list.hidden = words === undefined;
	list.replaceChildren(
		...(words ?? []).map((word) => {
			const item = document.createElement("li");
			item.textContent = word;
			return item;
		}),
	);
}

/** The browser's save dialog, where it has one. */
function dialog(): Picker | undefined {
	const open = (window as { showSaveFilePicker?: Picker }).showSaveFilePicker;
	return typeof open === "function" ? open.bind(window) : undefined;
}

function start(): void {
	const root = document.documentElement;
	const store = storage();
	const status = byId<HTMLParagraphElement>("scan-status");
	const video = byId<HTMLVideoElement>("video");
	const text = byId<HTMLInputElement>("entry-text");
	const feedback = byId<HTMLParagraphElement>("feedback");
	const submit = byId<HTMLFormElement>("entry").querySelector("button");
	const copy = byId<HTMLButtonElement>("copy");
	const share = byId<HTMLButtonElement>("share");
	const kind = byId<HTMLSelectElement>("size");
	const cancel = byId<HTMLButtonElement>("cancel");
	const toast = byId("toast");
	const note = byId<HTMLInputElement>("message");
	const probe = (flow: Flow) =>
		details({
			button: byId(`${flow}-probe`),
			panel: byId(`${flow}-debug`),
			verdict: byId(`${flow}-verdict`),
			list: byId(`${flow}-facts`),
		});
	const probes = { send: probe("send"), connect: probe("connect") };
	note.maxLength = limits.message;
	const sending: Shown = {
		status: byId("send-status"),
		bar: byId("send-progress"),
		percent: byId("send-percent"),
		trail: byId("send-trail"),
		meter: byId("send-meter"),
	};
	const choice = byId("choice");
	const save = byId<HTMLButtonElement>("save");
	const warning = byId("offer-warning");
	const lit = document.querySelectorAll<HTMLElement>(".awake");
	const awake = new Awake(screenLock, (held) => {
		for (const line of lit) line.hidden = !held;
	});
	document.addEventListener("visibilitychange", () => void awake.keep());
	document.addEventListener("pointerdown", () => void awake.keep());
	const receiving: Shown = {
		status: byId("receive-status"),
		bar: byId("receive-progress"),
		percent: byId("receive-percent"),
		trail: byId("receive-trail"),
		meter: byId("receive-meter"),
	};
	let file: File | undefined;
	let fetches = 0;
	let fetching: Fetch | undefined;
	let answer:
		| ((yes: boolean, handle?: FileSystemFileHandle) => void)
		| undefined;
	let kept: Staged | undefined;
	let url: string | undefined;
	let wanted = "";
	let address = "";
	let shownKey = "";
	let render = 0;
	let typed = 0;
	let offers = 0;
	let tried = false;
	let fading: ReturnType<typeof setTimeout> | undefined;
	let stop: (() => void) | undefined;
	let serving: Serve | undefined;

	/** Shows the header Cancel while a flow can still be stopped. */
	function guard(): void {
		const open = views.find((name) => !byId(name).hidden) ?? "home";
		const step = byId(open).dataset.stage;
		cancel.hidden = open === "home" || step === "done" || step === "failed";
	}

	function stage(flow: Flow, name: Stage, title = titles[flow][name]): void {
		byId(flow).dataset.stage = name;
		byId(`${flow}-title`).textContent = title ?? "";
		guard();
	}

	function tell(message: string): void {
		clearTimeout(fading);
		toast.textContent = message;
		fading = setTimeout(() => {
			toast.textContent = "";
		}, 3400);
	}

	/** Ends the current offer, also one that is still joining the room. */
	function quit(): void {
		offers++;
		void serving?.cancel("The sender stopped the transfer.");
		serving = undefined;
		void awake.need("send", false);
	}

	/** Shows the sent message, as the sender took it when the receiver joined. */
	function sent(): void {
		const message = note.value.trim();
		byId("sent-message").hidden = message === "";
		byId("sent-none").hidden = message !== "";
		byId("sent-text").textContent = message;
	}

	/** Offers the picked file in the room of `id`; a receiver that joins fixes the key. */
	function offer(id: string): void {
		quit();
		const mine = offers;
		kind.disabled = false;
		note.disabled = false;
		stage("send", "waiting");
		reset(sending, "Keep this tab open until the transfer finishes.");
		const shown = report(sending);
		if (file === undefined) return;
		const named = check(file.name);
		if (!named.ok) {
			shown.problem(named.error);
			stage("send", "failed");
			return;
		}
		void awake.need("send", true);
		void serve({
			join: { id, relays: defaults, stun, watch: probes.send.begin() },
			file: offered(file, named.name),
			message: () => note.value.trim() || undefined,
			report: {
				...shown,
				status(text) {
					kind.disabled = true;
					note.disabled = true;
					shown.status(text);
				},
				progress(stored, total) {
					if (mine === offers && byId("send").dataset.stage === "waiting") {
						sent();
						stage("send", "moving");
					}
					shown.progress(stored, total);
				},
			},
		}).then(async (started) => {
			if (mine !== offers)
				return void started.cancel("The sender stopped the transfer.");
			serving = started;
			const outcome = await started.outcome;
			if (mine !== offers) return;
			serving = undefined;
			void awake.need("send", false);
			sent();
			if (outcome.ok) {
				shown.settle("Sent. Hash verified by the receiver.");
				stage("send", "done");
			} else {
				shown.problem(outcome.error);
				stage("send", "failed");
			}
		});
	}

	/** Downloads the received copy; the Accept click is the consent, so the page also calls it when the copy is ready. */
	function download(): void {
		if (url === undefined) return;
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = wanted;
		anchor.click();
	}

	/** Ends the current receive; the copy in the page storage goes once the transfer has stopped. */
	function leave(): void {
		fetches++;
		void awake.need("receive", false);
		answer?.(false);
		const copy = kept;
		kept = undefined;
		if (url !== undefined) URL.revokeObjectURL(url);
		url = undefined;
		save.hidden = true;
		warning.hidden = true;
		void (
			fetching?.cancel("The receiver stopped the transfer.") ??
			Promise.resolve()
		)
			.then(() => copy?.remove())
			.then((fault) => {
				if (fault) console.warn(fault.error);
			});
		fetching = undefined;
	}

	function present(offer: Offer): void {
		stage("connect", "deciding");
		byId("room").hidden = true;
		byId("offer").hidden = false;
		byId("offer-message").hidden = offer.message === undefined;
		byId("offer-none").hidden = offer.message !== undefined;
		byId("offer-text").textContent = offer.message ?? "";
		wanted = offer.name;
		const name = byId("offer-name");
		name.textContent = offer.name;
		name.title = offer.name;
		byId("offer-size").textContent = size(offer.bytes);
	}

	/**
	 * Waits for the sender in the room of `id` and shows its offer. Without a save dialog the file goes to the page
	 * storage first, so an offer larger than the free quota is refused before the user is asked.
	 */
	function listen(id: string): void {
		leave();
		const mine = fetches;
		let handle: FileSystemFileHandle | undefined;
		let place: Place | undefined;
		let refused = false;
		let limit: string | undefined;
		stage("connect", "looking");
		byId("room").hidden = false;
		byId("offer").hidden = true;
		choice.hidden = true;
		warning.hidden = true;
		reset(
			receiving,
			"Keep this tab open. You can check the file before it is saved.",
		);
		const shown = report(receiving);
		void awake.need("receive", true);
		void fetch({
			join: { id, relays: defaults, stun, watch: probes.connect.begin() },
			report: shown,
			async decide(offer) {
				present(offer);
				place = dialog() === undefined ? await where() : undefined;
				if (place === "memory" && offer.bytes > cap) {
					limit = `The file needs ${size(offer.bytes)}. This window does not let the page store files, so the page keeps at most ${size(cap)} in memory. Open the page in a normal window, or receive it with the command-line tool.`;
					return false;
				}
				if (place === "database" && offer.bytes > shelf.limit) {
					limit = `The file is ${size(offer.bytes)}. For technical reasons, a private window can receive at most ${size(shelf.limit)}. Open the page in a normal, non-private window, or receive the file with the command-line tool.`;
					return false;
				}
				const free =
					place === "files" || place === "database" ? await space() : undefined;
				if (free !== undefined && offer.bytes > free) {
					limit = `The file needs ${size(offer.bytes)}, and this browser lets the page store ${size(free)} more. Receive it with the command-line tool or in a Chromium browser.`;
					return false;
				}
				if (place === "database" && offer.bytes > shelf.advised) {
					const label = document.createElement("strong");
					label.textContent = "Warning:";
					warning.replaceChildren(
						label,
						` in private mode, the maximum file size is ${size(shelf.limit)}; below ${size(shelf.advised)} is recommended. Your file is ${size(offer.bytes)}, so the browser might run out of memory.`,
					);
					warning.hidden = false;
				}
				shown.status("Check the filename and size before accepting.");
				choice.hidden = false;
				return new Promise<boolean>((resolve) => {
					const reply = (yes: boolean, picked?: FileSystemFileHandle) => {
						if (answer === reply) answer = undefined;
						handle = picked;
						refused = !yes;
						if (mine === fetches) {
							choice.hidden = true;
							warning.hidden ||= !yes;
							if (yes) stage("connect", "moving");
						}
						resolve(yes);
					};
					answer = reply;
				});
			},
			async create(offer) {
				const made =
					handle !== undefined
						? await chosen(handle)
						: place === "memory"
							? held(offer.name)
							: place === "database"
								? await shelved(offer.name, offer.bytes)
								: await staged(offer.name);
				if ("error" in made) return made;
				const store = "store" in made ? made.store : made;
				if (mine !== fetches) {
					await store.discard();
					return { error: "The receiver stopped the transfer." };
				}
				if ("store" in made) kept = made;
				return store;
			},
		}).then(async (started) => {
			if (mine !== fetches) {
				await started.cancel("The receiver stopped the transfer.");
				return;
			}
			fetching = started;
			const outcome = await started.outcome;
			if (mine !== fetches) return;
			fetching = undefined;
			void awake.need("receive", false);
			if (!outcome.ok) {
				if (refused) {
					shown.settle("Declined. No file was transferred.");
					stage("connect", "failed", "File declined");
				} else {
					shown.problem(limit ?? outcome.error);
					stage("connect", "failed");
				}
				return;
			}
			if (kept === undefined) {
				shown.settle(`Saved as ${outcome.saved}. Hash verified.`);
				stage("connect", "done");
				return;
			}
			const copy = await kept.file();
			if (mine !== fetches) return;
			if ("error" in copy) {
				shown.problem(copy.error);
				stage("connect", "failed");
				return;
			}
			url = URL.createObjectURL(copy);
			wanted = outcome.saved;
			save.hidden = false;
			download();
			shown.settle(
				"Received. Hash verified. The download has started. If the browser blocked it, save the file: the page deletes its copy when you leave this screen.",
			);
			stage("connect", "done");
		});
	}

	/** Shows one screen; "replace" keeps a link arrival from adding a history entry that Back would return to. */
	function show(view: View, entry: "push" | "replace" | "keep" = "push"): void {
		stop?.();
		stop = undefined;
		if (view !== "send") quit();
		if (view !== "connect") leave();
		for (const name of views) byId(name).hidden = name !== view;
		guard();
		if (entry === "replace") history.replaceState({ view }, "");
		else if (entry === "push" && history.state?.view !== view)
			history.pushState({ view }, "");
		byId(view).querySelector<HTMLElement>("h1")?.focus();
		if (view === "scan") scan();
		if (view === "home") tried = false;
	}

	function connect(
		id: string,
		words?: readonly string[],
		entry: "push" | "replace" = "push",
	): void {
		const code = byId("connect-code");
		code.textContent = group(id);
		code.hidden = words !== undefined;
		fill(byId("connect-words"), words);
		listen(id);
		show("connect", entry);
	}

	async function ticket(): Promise<void> {
		const mine = ++render;
		const bits = sizes.find((bits) => String(bits) === kind.value);
		const words = bits === undefined ? phrase() : undefined;
		const id =
			words === undefined
				? await create(bits)
				: await fromPhrase(words).then((found) => {
						if (!found.ok) throw new Error(found.error);
						return found.id;
					});
		if (mine !== render) return;
		offer(id);
		address = link(location.href, id);
		shownKey = words ?? group(id);
		const code = encode(address);
		const qr = byId("qr");
		qr.setAttribute("viewBox", `-4 -4 ${code.size + 8} ${code.size + 8}`);
		qr.querySelector("path")?.setAttribute("d", path(code));
		byId("code").textContent = group(id);
		byId("code").hidden = words !== undefined;
		fill(byId("words"), words?.split(" "));
	}

	async function send(picked: readonly File[]): Promise<void> {
		if (picked.length !== 1) {
			byId("drop-hint").textContent = "Drop one file at a time";
			return;
		}
		file = picked[0];
		byId("file-name").textContent = file?.name ?? "";
		byId("file-size").textContent = size(file?.size ?? 0);
		byId("file-name").title = file?.name ?? "";
		await ticket();
		show("send");
	}

	async function preview(): Promise<Entry> {
		const mine = ++typed;
		const entry = await understand(text.value);
		if (mine !== typed) return entry;
		feedback.classList.toggle("error", entry.kind === "error" && tried);
		text.setAttribute("aria-invalid", String(entry.kind === "error" && tried));
		const label = document.createElement("strong");
		if (entry.kind === "code") {
			label.textContent = group(entry.id);
			feedback.replaceChildren("Key ", label);
		} else if (entry.kind === "words") {
			label.textContent = entry.words.join(" ");
			feedback.replaceChildren("Reading: ", label);
		} else if (entry.kind === "error" && tried)
			feedback.textContent = entry.error;
		else feedback.textContent = "";
		return entry;
	}

	async function receive(): Promise<void> {
		tried = true;
		const entry = await preview();
		if (entry.kind === "code") connect(entry.id);
		else if (entry.kind === "words" && submit !== null) {
			submit.disabled = true;
			submit.setAttribute("aria-label", "Reading the words");
			const found = await fromPhrase(text.value);
			submit.disabled = false;
			submit.setAttribute("aria-label", "Receive");
			if (found.ok) connect(found.id, entry.words);
		} else {
			if (entry.kind === "empty")
				feedback.textContent = "Type the key or the words from the sender.";
			text.focus();
		}
	}

	function scan(): void {
		const halt = new AbortController();
		let stream: MediaStream | undefined;
		stop = () => {
			halt.abort();
			for (const track of stream?.getTracks() ?? []) track.stop();
			video.srcObject = null;
		};
		status.textContent = "Starting the camera";
		if (navigator.mediaDevices?.getUserMedia === undefined) {
			status.textContent =
				"This browser gives no camera access here. Enter the key instead.";
			return;
		}
		const look = async (): Promise<void> => {
			stream = await navigator.mediaDevices
				.getUserMedia({ video: { facingMode: "environment" }, audio: false })
				.then(
					(media) => media,
					() => undefined,
				);
			if (stream === undefined) {
				status.textContent =
					"The camera is not available, or access to it was refused. Enter the key instead.";
				return;
			}
			if (halt.signal.aborted) return stop?.();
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
			status.textContent = "Point the camera at the QR code.";
			while (!halt.signal.aborted) {
				for (const { rawValue } of await detector.detect(video)) {
					const found = await fromLink(rawValue);
					if (halt.signal.aborted) return;
					if (found.ok) return connect(found.id);
					status.textContent =
						"This QR code holds no peer-file-send link. Point the camera at the sender's code.";
				}
				await new Promise((done) => setTimeout(done, 150));
			}
		};
		look().then(undefined, (error: Error) => {
			status.textContent = `The scanner stopped: ${error.message}`;
		});
	}

	async function arrive(): Promise<void> {
		const fragment = location.hash.slice(1);
		if (fragment === "") return;
		history.replaceState(
			history.state,
			"",
			location.pathname + location.search,
		);
		const found = await fromLink(`#${fragment}`);
		if (found.ok) return connect(found.id, undefined, "replace");
		show("home", "replace");
		tried = true;
		text.value = fragment;
		text.setAttribute("aria-invalid", "true");
		feedback.classList.add("error");
		feedback.textContent = `The link is broken. ${found.error}`;
	}

	const flip = byId<HTMLButtonElement>("theme");
	const label = () =>
		flip.setAttribute(
			"aria-label",
			root.dataset.theme === "dark"
				? "Switch to light theme"
				: "Switch to dark theme",
		);
	flip.addEventListener("click", () => {
		choose(root, store, root.dataset.theme === "dark" ? "light" : "dark");
		label();
	});
	follow(root, store, label);
	label();
	installable(
		byId<HTMLButtonElement>("install"),
		byId("install-hint"),
		store !== undefined,
	);
	help(
		byId<HTMLButtonElement>("help"),
		byId<HTMLDialogElement>("help-dialog"),
		byId("licenses"),
	);

	for (const button of document.querySelectorAll<HTMLElement>("[data-go]"))
		button.addEventListener("click", () => {
			const view = button.dataset.go;
			if (isView(view)) show(view);
		});
	cancel.addEventListener("click", () => show("home"));
	byId("type-key").addEventListener("click", () => {
		show("home");
		text.focus();
	});
	const pick = byId<HTMLInputElement>("pick");
	byId("pick-button").addEventListener("click", () => pick.click());
	pick.addEventListener("change", () => {
		void send([...(pick.files ?? [])]);
		pick.value = "";
	});
	kind.value = key(store);
	kind.addEventListener("change", () => {
		keep(store, kind.value);
		void ticket();
	});

	const carries = (event: DragEvent) =>
		event.dataTransfer?.types.includes("Files") === true &&
		!byId("home").hidden;
	document.addEventListener("dragover", (event) => {
		if (!carries(event)) return;
		event.preventDefault();
		document.body.classList.add("dragging");
		byId("drop-hint").textContent = "Drop to send";
	});
	const settle = () => {
		document.body.classList.remove("dragging");
		byId("drop-hint").textContent = "Choose a file or drop it here";
	};
	document.addEventListener("dragleave", (event) => {
		if (event.relatedTarget === null) settle();
	});
	document.addEventListener("drop", (event) => {
		if (!carries(event)) return;
		event.preventDefault();
		settle();
		void send([...(event.dataTransfer?.files ?? [])]);
	});

	const put = (value: string, done: string) =>
		navigator.clipboard.writeText(value).then(
			() => tell(done),
			() => tell("Copying is blocked here. Select the key and copy it."),
		);
	copy.addEventListener("click", () => put(address, "Link copied"));
	byId("copy-key").addEventListener("click", () => put(shownKey, "Key copied"));
	share.hidden = !("share" in navigator);
	share.addEventListener("click", () =>
		navigator.share({ url: address }).then(undefined, (error: Error) => {
			if (error.name !== "AbortError") tell("Sharing failed");
		}),
	);

	text.addEventListener("input", () => void preview());
	byId("entry").addEventListener("submit", (event) => {
		event.preventDefault();
		void receive();
	});

	const accept = byId<HTMLButtonElement>("accept");
	const refuse = byId<HTMLButtonElement>("refuse");
	const wait = (busy: boolean) => {
		accept.disabled = busy;
		refuse.disabled = busy;
	};
	accept.addEventListener("click", () => {
		const reply = answer;
		const open = dialog();
		if (reply === undefined) return;
		if (open === undefined) return reply(true);
		wait(true);
		open({ suggestedName: wanted }).then(
			(handle) => {
				wait(false);
				reply(true, handle);
			},
			(error: unknown) => {
				wait(false);
				if (error instanceof DOMException && error.name === "AbortError")
					return;
				receiving.status.lastChild?.replaceWith(
					`The save dialog failed (${error instanceof Error ? error.name : "unknown error"}). Try again, or decline.`,
				);
			},
		);
	});
	refuse.addEventListener("click", () => answer?.(false));
	save.addEventListener("click", download);
	void sweep().then((fault) => {
		if (fault) console.warn(fault.error);
	});

	addEventListener("popstate", (event) => {
		const view = event.state?.view;
		const ready =
			isView(view) &&
			view !== "connect" &&
			(view !== "send" || file !== undefined);
		show(ready ? view : "home", "keep");
		if (view === "send" && file !== undefined) void ticket();
	});
	addEventListener("hashchange", () => void arrive());
	history.replaceState({ view: "home" }, "");
	void arrive();
}

if (window.top === window.self) start();
else
	document.body.replaceChildren(
		"peer-file-send does not run inside a frame. Open it in its own tab.",
	);
