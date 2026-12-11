import { createStrategy } from "./shim.mjs";
import { clearUserIdentity, createRelayManager, createRelayScopedStore, createUserIdentity, exportUserIdentity, fromJson, getRelays, hashTopic, importUserIdentity, libName, makeSocket, mkErr, roles, scale, setRelayConnectivity, toJson, unrefTimer } from "@trystero-p2p/core";

// src/index.ts
const unreachable = (x) => {
	throw mkErr(`unreachable: ${String(x)}`);
};
const relayManager = /*@__PURE__*/ createRelayManager((client) => client.socket, (client) => client.close?.());
const topicSessions = /*@__PURE__*/ new Map();
const infoHashToTopic = /*@__PURE__*/ new Map();
const handledSignals = /*@__PURE__*/ new Map();
const topicStates = /*@__PURE__*/ createRelayScopedStore();
const trackerAction = "announce";
const hashLimit = 20;
const offersPerAnnounce = 1;
const requestedPeers = 3;
const defaultAnnounceMs = 1e4;
const dormantAnnounceMs = 12e4;
const offerRetentionMs = 12e4;
const signalDedupeWindowMs = 4e3;
const defaultRedundancy = 3;
const resolveSessionInfoHash = (topicSession) => {
	if (topicSession.closed) return Promise.resolve(null);
	if (topicSession.infoHash !== null) return Promise.resolve(topicSession.infoHash);
	return topicSession.infoHashP ??= hashTopic(topicSession.rootTopic).then((fullHash) => {
		if (topicSession.closed) return null;
		const hash = fullHash.slice(0, hashLimit);
		topicSession.infoHash = hash;
		infoHashToTopic.set(hash, topicSession.rootTopic);
		return hash;
	}, (err) => {
		topicSession.infoHashP = null;
		throw err;
	});
};
const acquirePeerSession = (rootTopic, peerId) => {
	let topicSession = topicSessions.get(rootTopic);
	if (!topicSession || topicSession.closed) {
		topicSession = {
			rootTopic,
			closed: false,
			infoHash: null,
			infoHashP: null,
			peers: /* @__PURE__ */ new Map()
		};
		topicSessions.set(rootTopic, topicSession);
		resolveSessionInfoHash(topicSession).catch(() => {});
	}
	let peerSession = topicSession.peers.get(peerId);
	if (!peerSession) {
		peerSession = {
			subscriberCount: 0,
			nextGeneration: 0,
			pool: {
				phase: "idle",
				offers: /* @__PURE__ */ new Map()
			}
		};
		topicSession.peers.set(peerId, peerSession);
	}
	peerSession.subscriberCount += 1;
	return {
		topicSession,
		peerSession
	};
};
const disposeOfferPool = (peerSession) => {
	switch (peerSession.pool.phase) {
		case "idle":
		case "generating": {
			const existingOffers = [...peerSession.pool.offers.values()];
			peerSession.pool.offers.clear();
			peerSession.pool = { phase: "closed" };
			existingOffers.forEach((offer) => {
				offer.reclaim?.();
			});
			return;
		}
		case "closed": return;
		default: unreachable(peerSession.pool);
	}
};
const releasePeerSession = (topicSession, peerId, peerSession) => {
	peerSession.subscriberCount = Math.max(0, peerSession.subscriberCount - 1);
	if (peerSession.subscriberCount === 0) {
		disposeOfferPool(peerSession);
		if (topicSession.peers.get(peerId) === peerSession) topicSession.peers.delete(peerId);
	}
	if (topicSession.peers.size === 0 && !topicSession.closed) {
		topicSession.closed = true;
		if (topicSession.infoHash !== null) infoHashToTopic.delete(topicSession.infoHash);
		if (topicSessions.get(topicSession.rootTopic) === topicSession) topicSessions.delete(topicSession.rootTopic);
	}
};
const send = (client, topicSession, peerId, payload) => {
	const transmit = (infoHash) => {
		if (infoHash === null || client.isClosed) return;
		client.send(toJson({
			action: trackerAction,
			info_hash: infoHash,
			peer_id: peerId,
			...payload
		}));
	};
	if (topicSession.infoHash !== null && !topicSession.closed) {
		transmit(topicSession.infoHash);
		return Promise.resolve();
	}
	return resolveSessionInfoHash(topicSession).then(transmit);
};
const warn = (url, msg, didFail = false) => console.warn(`${libName}: torrent tracker ${didFail ? "failure" : "warning"} from ${url} - ${msg}`);
const takeOutstandingOffer = (peerSession, offerId, action) => {
	if (peerSession.pool.phase === "closed") return;
	const offer = peerSession.pool.offers.get(offerId);
	if (!offer) return;
	peerSession.pool.offers.delete(offerId);
	offer[action]?.();
	return offer;
};
const pruneOutstandingOffers = (peerSession) => {
	if (peerSession.pool.phase === "closed") return;
	const now = Date.now();
	for (const [offerId, offer] of peerSession.pool.offers) if (now - offer.createdAt > offerRetentionMs) takeOutstandingOffer(peerSession, offerId, "reclaim");
};
const ensureOutstandingOffers = async (peerSession, getOffers) => {
	while (peerSession.pool.phase === "generating") await peerSession.pool.promise;
	if (peerSession.pool.phase === "closed") return null;
	pruneOutstandingOffers(peerSession);
	if (peerSession.pool.phase !== "idle") return null;
	const { offers } = peerSession.pool;
	const missingOffers = Math.max(0, offersPerAnnounce - offers.size);
	if (missingOffers === 0) return offers;
	const generation = ++peerSession.nextGeneration;
	const { promise, resolve } = Promise.withResolvers();
	peerSession.pool = {
		phase: "generating",
		offers,
		promise,
		generation
	};
	try {
		const allocated = await getOffers(missingOffers);
		if (peerSession.pool.phase !== "generating" || peerSession.pool.generation !== generation) {
			allocated.forEach((offer) => {
				offer.reclaim?.();
			});
			return null;
		}
		const createdAt = Date.now();
		allocated.forEach((peerAndOffer) => {
			offers.set(peerAndOffer.offerId, {
				...peerAndOffer,
				createdAt
			});
		});
		peerSession.pool = {
			phase: "idle",
			offers
		};
		return offers;
	} catch (err) {
		if (peerSession.pool.phase === "generating" && peerSession.pool.generation === generation) peerSession.pool = {
			phase: "idle",
			offers
		};
		throw err;
	} finally {
		resolve();
	}
};
const joinRoom = /*@__PURE__*/ createStrategy({
	defaultConfig: { trickleIce: false },
	init: (config) => getRelays(config, defaultRelayUrls, defaultRedundancy).map((rawUrl) => {
		const client = relayManager.register(rawUrl, () => {
			const created = makeSocket(rawUrl, (rawData) => {
				const parsed = fromJson(rawData);
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
				const data = parsed;
				const errMsg = data["failure reason"];
				const warnMsg = data["warning message"];
				const { interval } = data;
				const topic = typeof data.info_hash === "string" ? infoHashToTopic.get(data.info_hash) : void 0;
				if (errMsg) {
					if (config.relayConfig?.warnOnRelayFailure !== false) warn(created.url, errMsg, true);
					return;
				}
				if (warnMsg && config.relayConfig?.warnOnRelayFailure !== false) warn(created.url, warnMsg);
				const peerMap = topic ? topicStates.forRelay(created)[topic] : void 0;
				if (!peerMap || !topic) return;
				if (interval) {
					const clampedMs = Math.min(Math.max(interval * 1e3, defaultAnnounceMs), offerRetentionMs);
					peerMap.forEach((state) => {
						state.announceMs = clampedMs;
					});
				}
				if ((data.offer || data.answer) && data.offer_id) {
					const signalType = data.offer ? "offer" : "answer";
					const nowMs = Date.now();
					for (const [key, handledAtMs] of handledSignals) if (nowMs - handledAtMs > signalDedupeWindowMs * 6) handledSignals.delete(key);
					for (const state of peerMap.values()) {
						if (state.peerId && data.peer_id === state.peerId) continue;
						if (data.to_peer_id && state.peerId && data.to_peer_id !== state.peerId) continue;
						const signalKey = `${topic}:${state.peerId}:${signalType}:${data.offer_id}:${data.peer_id ?? ""}`;
						const lastHandledMs = handledSignals.get(signalKey);
						if (typeof lastHandledMs === "number" && nowMs - lastHandledMs < signalDedupeWindowMs) continue;
						handledSignals.set(signalKey, nowMs);
						state.handler(data);
					}
				}
			}, () => Object.values(topicStates.forRelay(created)).forEach((peerMap) => peerMap.forEach((state) => void state.announce())));
			return created;
		});
		return relayManager.lease(client, client.ready);
	}),
	subscribe: (client, rootTopic, _, onMessage, getOffers, context) => {
		const relayTopics = topicStates.forRelay(client);
		const subscriptionToken = Symbol(rootTopic);
		const isPassive = Boolean(context?.config.passive);
		const peerId = context?.peerId ?? "";
		const { topicSession, peerSession } = acquirePeerSession(rootTopic, peerId);
		const peerMap = relayTopics[rootTopic] ??= /* @__PURE__ */ new Map();
		const prevState = peerMap.get(peerId);
		if (prevState && prevState.passiveTimer !== null) {
			clearTimeout(prevState.passiveTimer);
			prevState.passiveTimer = null;
		}
		const topicState = {
			announce: async () => {
				if (peerMap.get(peerId)?.token !== subscriptionToken) return;
				if (isPassive) {
					await send(client, topicSession, peerId, {
						left: 0,
						numwant: requestedPeers,
						offers: []
					});
					return;
				}
				let outstandingOffers;
				try {
					outstandingOffers = await ensureOutstandingOffers(peerSession, getOffers);
				} catch (error) {
					if (peerMap.get(peerId)?.token !== subscriptionToken) return;
					throw error;
				}
				if (!outstandingOffers || peerMap.get(peerId)?.token !== subscriptionToken) return;
				const offers = [...outstandingOffers.entries()].map(([id, { offer }]) => ({
					offer_id: id,
					offer: {
						type: "offer",
						sdp: offer
					}
				}));
				await send(client, topicSession, peerId, {
					numwant: requestedPeers,
					offers
				});
			},
			announceMs: defaultAnnounceMs,
			handler: (data) => {
				if (data.offer && data.peer_id && data.offer_id) onMessage(rootTopic, {
					offer: data.offer.sdp,
					offerId: data.offer_id,
					peerId: data.peer_id
				}, (_, signal) => void send(client, topicSession, peerId, {
					answer: {
						type: "answer",
						sdp: fromJson(signal).answer
					},
					offer_id: data.offer_id,
					to_peer_id: data.peer_id
				}));
				else if (data.answer && data.offer_id && data.peer_id) {
					const offer = takeOutstandingOffer(peerSession, data.offer_id, "claim");
					if (offer) {
						onMessage(rootTopic, {
							answer: data.answer.sdp,
							offerId: data.offer_id,
							peerId: data.peer_id,
							peer: offer.peer
						}, () => {});
						topicState.announce();
					}
				}
			},
			peerId,
			passiveTimer: null,
			token: subscriptionToken
		};
		peerMap.set(peerId, topicState);
		if (isPassive) {
			const schedulePassiveAnnounce = () => {
				if (peerMap.get(peerId)?.token !== subscriptionToken) return;
				topicState.announce();
				if (peerMap.get(peerId)?.token !== subscriptionToken) return;
				if (topicState.passiveTimer !== null) clearTimeout(topicState.passiveTimer);
				topicState.passiveTimer = setTimeout(schedulePassiveAnnounce, Math.max(topicState.announceMs, dormantAnnounceMs));
				unrefTimer(topicState.passiveTimer);
			};
			schedulePassiveAnnounce();
		}
		let closed = false;
		return () => {
			if (closed) return;
			closed = true;
			if (topicState.passiveTimer !== null) {
				clearTimeout(topicState.passiveTimer);
				topicState.passiveTimer = null;
			}
			if (peerMap.get(peerId)?.token === subscriptionToken) {
				peerMap.delete(peerId);
				if (peerMap.size === 0 && relayTopics[rootTopic] === peerMap) delete relayTopics[rootTopic];
			}
			releasePeerSession(topicSession, peerId, peerSession);
		};
	},
	announce: async (client, rootTopic, _selfTopic, context) => {
		const state = topicStates.forRelay(client)[rootTopic]?.get(context?.peerId ?? "");
		await state?.announce();
		return state?.announceMs ?? defaultAnnounceMs;
	}
});
const getRelaySockets = () => relayManager.getSockets();
const defaultRelayUrls = [
	"wss://open.ftorrent.com",
	"wss://tracker.webtorrent.dev",
	"wss://tracker.openwebtorrent.com",
	"wss://tracker.btorrent.xyz",
	"wss://tracker.files.fm:7073/announce"
];

export { clearUserIdentity, createUserIdentity, defaultRelayUrls, exportUserIdentity, getRelaySockets, importUserIdentity, joinRoom, roles, scale, setRelayConnectivity };