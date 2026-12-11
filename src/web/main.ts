/**
 * The page: screens to send, receive and scan, the theme setting, and the link fragment.
 * Peer and user text reaches the page only through textContent and attributes.
 */

import {
	create,
	fromLink,
	fromPhrase,
	group,
	link,
	sizes,
} from "../core/id.ts";
import { create as phrase, read } from "../core/phrase.ts";
import { encode, path } from "../core/qr.ts";
import { type Choice, choose, follow, saved, storage } from "./theme.ts";

type View = "home" | "send" | "receive" | "scan" | "connect";

type Entry =
	| { readonly kind: "empty" }
	| { readonly kind: "code"; readonly id: string }
	| { readonly kind: "words"; readonly words: readonly string[] }
	| { readonly kind: "error"; readonly error: string };

const views: readonly View[] = ["home", "send", "receive", "scan", "connect"];

function byId<T extends HTMLElement>(id: string): T {
	const node = document.getElementById(id);
	if (node === null) throw new Error(`The page has no element #${id}.`);
	return node as T;
}

function isView(value: unknown): value is View {
	return views.includes(value as View);
}

/** A byte count for people: 1 decimal place from kB on. */
function size(bytes: number): string {
	const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"];
	const step = Math.min(
		units.length - 1,
		Math.max(0, Math.floor(Math.log10(Math.max(bytes, 1)) / 3)),
	);
	return new Intl.NumberFormat(undefined, {
		style: "unit",
		unit: units[step],
		unitDisplay: "short",
		maximumFractionDigits: step === 0 ? 0 : 1,
	}).format(bytes / 1000 ** step);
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

/** Reads a code, a link or a phrase; a phrase is only read here, its ID comes from `fromPhrase` on submit. */
async function understand(text: string): Promise<Entry> {
	if (text.trim() === "") return { kind: "empty" };
	const code = await fromLink(text);
	if (code.ok) return { kind: "code", id: code.id };
	const found = read(text);
	if (found.ok) return { kind: "words", words: found.words };
	return {
		kind: "error",
		error: /[0-9#-]/.test(text) ? code.error : found.error,
	};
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
	let files: readonly File[] = [];
	let address = "";
	let render = 0;
	let typed = 0;
	let tried = false;
	let stop: (() => void) | undefined;

	/** Shows one screen; "replace" keeps a link arrival from adding a history entry that Back would return to. */
	function show(view: View, entry: "push" | "replace" | "keep" = "push"): void {
		stop?.();
		stop = undefined;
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
		if (picked.length === 0) return;
		files = picked;
		const total = files.reduce((sum, file) => sum + file.size, 0);
		byId("file-name").textContent =
			files.length === 1 ? (files[0]?.name ?? "") : `${files.length} files`;
		byId("file-size").textContent = size(total);
		byId("file-name").title = files.map((file) => file.name).join("\n");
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

	addEventListener("popstate", (event) => {
		const view = event.state?.view;
		show(
			isView(view) && (view !== "send" || files.length > 0) ? view : "home",
			"keep",
		);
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
