/**
 * The page: screens to send, receive and scan, the theme setting, and the link fragment.
 * Peer and user text reaches the page only through textContent and attributes.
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
import { offered } from "./files.ts";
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
import { type Choice, choose, follow, saved, storage } from "./theme.ts";

type View = "home" | "send" | "receive" | "scan" | "connect";

const views: readonly View[] = ["home", "send", "receive", "scan", "connect"];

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
	const text = byId<HTMLTextAreaElement>("entry-text");
	const feedback = byId<HTMLDivElement>("feedback");
	const submit = byId<HTMLFormElement>("entry").querySelector("button");
	const copy = byId<HTMLButtonElement>("copy");
	const share = byId<HTMLButtonElement>("share");
	const code = byId<HTMLFieldSetElement>("size");
	const close = byId<HTMLButtonElement>("send-close");
	const note = byId<HTMLInputElement>("message");
	note.maxLength = limits.message;
	const sending: Shown = {
		status: byId("send-status"),
		bar: byId("send-progress"),
		meter: byId("send-meter"),
	};
	const title = byId("connect-title");
	const choice = byId("choice");
	const exit = byId<HTMLButtonElement>("connect-close");
	const save = byId<HTMLButtonElement>("save");
	const warning = byId("offer-warning");
	const awake = new Awake(screenLock);
	document.addEventListener("visibilitychange", () => void awake.keep());
	document.addEventListener("pointerdown", () => void awake.keep());
	const receiving: Shown = {
		status: byId("receive-status"),
		bar: byId("receive-progress"),
		meter: byId("receive-meter"),
	};
	let file: File | undefined;
	let room: string | undefined;
	let fetches = 0;
	let fetching: Fetch | undefined;
	let answer:
		| ((yes: boolean, handle?: FileSystemFileHandle) => void)
		| undefined;
	let kept: Staged | undefined;
	let url: string | undefined;
	let wanted = "";
	let address = "";
	let render = 0;
	let typed = 0;
	let offers = 0;
	let tried = false;
	let stop: (() => void) | undefined;
	let serving: Serve | undefined;

	/** Ends the current offer, also one that is still joining the room. */
	function quit(): void {
		offers++;
		void serving?.cancel("The sender stopped the transfer.");
		serving = undefined;
		void awake.need("send", false);
	}

	/** Offers the picked file in the room of `id`; a receiver that joins fixes the code. */
	function offer(id: string): void {
		quit();
		const mine = offers;
		code.disabled = false;
		note.disabled = false;
		close.textContent = "Cancel";
		reset(sending, "Waiting for the receiver.");
		const shown = report(sending);
		if (file === undefined) return;
		const named = check(file.name);
		if (!named.ok) {
			shown.problem(named.error);
			return;
		}
		void awake.need("send", true);
		void serve({
			join: { id, relays: defaults, stun },
			file: offered(file, named.name),
			message: () => note.value.trim() || undefined,
			report: {
				...shown,
				status(text) {
					code.disabled = true;
					note.disabled = true;
					shown.status(text);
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
			close.textContent = "Done";
			if (outcome.ok) shown.settle("Sent. Hash verified by the receiver.");
			else shown.problem(outcome.error);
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
		title.textContent = "Accept this file?";
		byId("room").hidden = true;
		byId("offer").hidden = false;
		const line = byId("offer-message");
		const label = document.createElement("small");
		label.textContent = "Message from the sender, not verified";
		line.hidden = offer.message === undefined;
		line.replaceChildren(
			...(offer.message === undefined ? [] : [label, `“${offer.message}”`]),
		);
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
		room = id;
		let handle: FileSystemFileHandle | undefined;
		let place: Place | undefined;
		let refused = false;
		let limit: string | undefined;
		title.textContent = "Looking for the sender";
		byId("room").hidden = false;
		byId("offer").hidden = true;
		choice.hidden = true;
		warning.hidden = true;
		exit.textContent = "Cancel";
		reset(
			receiving,
			"Keep this page open. You can check the file before it is saved.",
		);
		const shown = report(receiving);
		void awake.need("receive", true);
		void fetch({
			join: { id, relays: defaults, stun },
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
				shown.status("Check the name and the size, then accept or refuse.");
				choice.hidden = false;
				return new Promise<boolean>((resolve) => {
					const reply = (yes: boolean, picked?: FileSystemFileHandle) => {
						if (answer === reply) answer = undefined;
						handle = picked;
						refused = !yes;
						if (mine === fetches) {
							choice.hidden = true;
							warning.hidden ||= !yes;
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
								? await shelved(offer.name)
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
			exit.textContent = "Done";
			if (!outcome.ok) {
				if (refused) shown.settle("Refused.");
				else shown.problem(limit ?? outcome.error);
				return;
			}
			title.textContent = "Received";
			if (kept === undefined) {
				shown.settle(`Saved as ${outcome.saved}. Hash verified.`);
				return;
			}
			const copy = await kept.file();
			if (mine !== fetches) return;
			if ("error" in copy) {
				shown.problem(copy.error);
				return;
			}
			url = URL.createObjectURL(copy);
			wanted = outcome.saved;
			save.hidden = false;
			download();
			shown.settle(
				"Received. Hash verified. The download has started. If the browser blocked it, save the file: the page deletes its copy when you leave this screen.",
			);
		});
	}

	/** Shows one screen; "replace" keeps a link arrival from adding a history entry that Back would return to. */
	function show(view: View, entry: "push" | "replace" | "keep" = "push"): void {
		stop?.();
		stop = undefined;
		if (view !== "send") quit();
		if (view !== "connect") leave();
		for (const name of views) byId(name).hidden = name !== view;
		if (entry === "replace") history.replaceState({ view }, "");
		else if (entry === "push" && history.state?.view !== view)
			history.pushState({ view }, "");
		byId(view).querySelector<HTMLElement>("h1, h2")?.focus();
		if (view === "scan") scan();
		if (view === "receive") {
			tried = false;
			text.focus();
		}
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
		const value =
			document.querySelector<HTMLInputElement>('input[name="size"]:checked')
				?.value ?? "128";
		const bits = sizes.find((bits) => String(bits) === value);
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
		const code = encode(address);
		const qr = byId("qr");
		qr.setAttribute("viewBox", `-4 -4 ${code.size + 8} ${code.size + 8}`);
		qr.querySelector("path")?.setAttribute("d", path(code));
		byId("code").textContent = group(id);
		byId("code").hidden = words !== undefined;
		fill(byId("words"), words?.split(" "));
		const ticket = byId("ticket");
		ticket.classList.remove("printing");
		void ticket.offsetWidth;
		ticket.classList.add("printing");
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
		copy.textContent = "Copy link";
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
			feedback.replaceChildren("Code ", label);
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
			submit.textContent = "Reading the words";
			const found = await fromPhrase(text.value);
			submit.disabled = false;
			submit.textContent = "Receive";
			if (found.ok) connect(found.id, entry.words);
		} else {
			if (entry.kind === "empty")
				feedback.textContent = "Type the code or the words from the sender.";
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
				"This browser gives no camera access here. Enter the code instead.";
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
					"The camera is not available, or access to it was refused. Enter the code instead.";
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
		show("receive", "replace");
		tried = true;
		text.value = fragment;
		text.setAttribute("aria-invalid", "true");
		feedback.classList.add("error");
		feedback.textContent = `The link is broken. ${found.error}`;
	}

	for (const input of document.querySelectorAll<HTMLInputElement>(
		'input[name="theme"]',
	)) {
		input.checked = input.value === saved(store);
		input.addEventListener("change", () =>
			choose(root, store, input.value as Choice),
		);
	}
	follow(root, store);

	for (const button of document.querySelectorAll<HTMLElement>("[data-go]"))
		button.addEventListener("click", () => {
			const view = button.dataset.go;
			if (isView(view)) show(view);
		});
	const pick = byId<HTMLInputElement>("pick");
	byId("pick-button").addEventListener("click", () => pick.click());
	pick.addEventListener("change", () => {
		void send([...(pick.files ?? [])]);
		pick.value = "";
	});
	for (const input of document.querySelectorAll<HTMLInputElement>(
		'input[name="size"]',
	))
		input.addEventListener("change", () => void ticket());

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
		byId("drop-hint").textContent = "or drop it here";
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

	copy.addEventListener("click", () =>
		navigator.clipboard.writeText(address).then(
			() => {
				copy.textContent = "Link copied";
			},
			() => {
				copy.textContent = "Copying is blocked; select the code";
			},
		),
	);
	share.hidden = !("share" in navigator);
	share.addEventListener("click", () =>
		navigator.share({ url: address }).then(undefined, (error: Error) => {
			if (error.name !== "AbortError") share.textContent = "Sharing failed";
		}),
	);

	text.addEventListener("input", () => void preview());
	text.addEventListener("keydown", (event) => {
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			byId<HTMLFormElement>("entry").requestSubmit();
		}
	});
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
					`The save dialog failed (${error instanceof Error ? error.name : "unknown error"}). Try again, or refuse.`,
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
			(view !== "send" || file !== undefined) &&
			(view !== "connect" || room !== undefined);
		show(ready ? view : "home", "keep");
		if (view === "send" && file !== undefined) void ticket();
		if (view === "connect" && room !== undefined) listen(room);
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
