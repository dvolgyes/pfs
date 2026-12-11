const born = Date.now();
const pending = new Map();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
	event.waitUntil(self.clients.claim()),
);

self.addEventListener("message", (event) => {
	const { id, name, bytes, readable, port } = event.data;
	if (readable) pending.set(id, { name, bytes, readable });
	port?.postMessage({ born });
});

self.addEventListener("fetch", (event) => {
	const id = new URL(event.request.url).pathname.split("/download/")[1];
	const item = pending.get(id);
	if (!item) return;
	pending.delete(id);
	event.respondWith(
		new Response(item.readable, {
			headers: {
				"content-type": "application/octet-stream",
				"content-disposition": `attachment; filename="${item.name}"`,
				"content-length": String(item.bytes),
			},
		}),
	);
});
