/**
 * The service worker, so that the page can be installed and opens offline. It asks the network first, so an online
 * visit always runs the current page; only when the network fails does it answer with the copy that it stored at
 * install time. It handles only GET requests inside its own scope, looks only in its own cache (the origin, such as
 * dvolgyes.github.io, can hold the caches of other sites), and stores no transfer data. It leaves image requests (the
 * tab and Apple icons) to the browser: Firefox logs an error when a navigation cancels an icon load that a service
 * worker handles, and an offline page needs no tab icon. A classic script, because tsc
 * output is an ES module; scripts/web.mjs fills in the page's files and a hash of them as the version.
 */
{
	const files = ["%FILES%"];
	const name = "peer-file-send-%VERSION%";

	addEventListener("install", (event) => {
		event.waitUntil(
			caches
				.open(name)
				.then((cache) =>
					cache.addAll(
						files.map((file) => new Request(file, { cache: "reload" })),
					),
				),
		);
	});

	addEventListener("activate", (event) => {
		event.waitUntil(
			caches
				.keys()
				.then((keys) =>
					Promise.all(
						keys
							.filter(
								(key) => key.startsWith("peer-file-send-") && key !== name,
							)
							.map((key) => caches.delete(key)),
					),
				)
				.then(() => clients.claim()),
		);
	});

	addEventListener("fetch", (event) => {
		const { request } = event;
		if (
			request.method !== "GET" ||
			request.destination === "image" ||
			!request.url.startsWith(registration.scope)
		)
			return;
		event.respondWith(
			fetch(request).catch(async (error) => {
				const copy = await caches.match(request, {
					cacheName: name,
					ignoreSearch: true,
				});
				if (copy === undefined) throw error;
				return copy;
			}),
		);
	});
}
