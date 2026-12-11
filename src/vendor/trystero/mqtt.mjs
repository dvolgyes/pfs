import createTopicStrategy from "./topic-strategy.mjs";
import mqtt from "mqtt";
import { clearUserIdentity, createRelayManager, createUserIdentity, exportUserIdentity, getRelays, importUserIdentity, mkErr, roles, scale, socketInitialFailureSymbol, toJson } from "@trystero-p2p/core";

// src/index.ts
const unreachable = (x) => {
	throw mkErr(`unreachable: ${String(x)}`);
};
const defaultRedundancy = 4;
const clientSessions = /*@__PURE__*/ new WeakMap();
const getClientSession = (client) => {
	let session = clientSessions.get(client);
	if (!session) {
		session = {
			ended: false,
			warnOnFailure: true,
			listenersAttached: false,
			pendingBatch: null,
			onEndCleanups: /* @__PURE__ */ new Set(),
			topics: Object.create(null)
		};
		clientSessions.set(client, session);
	}
	return session;
};
const relayManager = /*@__PURE__*/ createRelayManager((client) => client.stream?.socket, (client) => {
	const session = getClientSession(client);
	session.ended = true;
	session.onEndCleanups.forEach((fn) => fn());
	session.onEndCleanups.clear();
	client.end(true);
}, (client) => Boolean(clientSessions.get(client)?.ended || client.disconnecting || client.disconnected));
const logClientError = (session, err) => {
	if (session.warnOnFailure) console.error(err);
};
const runSubscribeBatch = (client, session, topicsToSubscribe, replayAnnouncementsOnSuccess) => {
	if (topicsToSubscribe.length === 0) return Promise.resolve();
	if (!client.connected || client.disconnecting || session.ended) {
		topicsToSubscribe.forEach((topic) => {
			const entry = session.topics[topic];
			if (!entry) return;
			if (entry.refs === 0) {
				delete session.topics[topic];
				return;
			}
			entry.subscription = { phase: "failed" };
		});
		return Promise.resolve();
	}
	const { promise: subPromise, resolve: resolveSub } = Promise.withResolvers();
	topicsToSubscribe.forEach((topic) => {
		const entry = session.topics[topic];
		if (entry) entry.subscription = {
			phase: "subscribing",
			promise: subPromise
		};
	});
	client.subscribeAsync(topicsToSubscribe).then(() => {
		topicsToSubscribe.forEach((topic) => {
			const entry = session.topics[topic];
			if (!entry) return;
			if (entry.refs === 0) {
				delete session.topics[topic];
				if (!client.disconnecting && !session.ended) client.unsubscribe(topic);
				return;
			}
			if (entry.subscription.phase === "subscribing" && entry.subscription.promise === subPromise) entry.subscription = { phase: "subscribed" };
			if (replayAnnouncementsOnSuccess && entry.announcement !== null && client.connected) client.publish(topic, entry.announcement);
		});
		resolveSub();
	}, (err) => {
		logClientError(session, err);
		topicsToSubscribe.forEach((topic) => {
			const entry = session.topics[topic];
			if (!entry) return;
			if (entry.refs === 0) {
				delete session.topics[topic];
				return;
			}
			if (entry.subscription.phase === "subscribing" && entry.subscription.promise === subPromise) entry.subscription = { phase: "failed" };
		});
		resolveSub();
	});
	return subPromise;
};
const ensureSubscribed = (client, session, topic) => {
	const entry = session.topics[topic];
	if (!entry || entry.refs <= 0) return Promise.resolve();
	switch (entry.subscription.phase) {
		case "subscribed": return Promise.resolve();
		case "batch-queued":
		case "subscribing": return entry.subscription.promise;
		case "local-only":
		case "failed": break;
		default: return unreachable(entry.subscription);
	}
	let batch = session.pendingBatch;
	if (!batch) {
		const topics = /* @__PURE__ */ new Set();
		const { promise, resolve } = Promise.withResolvers();
		batch = {
			topics,
			promise
		};
		session.pendingBatch = batch;
		queueMicrotask(() => {
			if (session.pendingBatch?.promise === promise) session.pendingBatch = null;
			const activeTopics = [];
			const concurrentPromises = [];
			topics.forEach((queuedTopic) => {
				const current = session.topics[queuedTopic];
				if (!current || current.refs <= 0) {
					if (current && current.subscription.phase !== "subscribing") delete session.topics[queuedTopic];
					return;
				}
				switch (current.subscription.phase) {
					case "batch-queued":
						if (current.subscription.promise === promise) activeTopics.push(queuedTopic);
						else concurrentPromises.push(current.subscription.promise);
						return;
					case "subscribing":
						concurrentPromises.push(current.subscription.promise);
						return;
					case "local-only":
					case "failed":
						activeTopics.push(queuedTopic);
						return;
					case "subscribed": return;
					default: unreachable(current.subscription);
				}
			});
			const subP = runSubscribeBatch(client, session, activeTopics, false);
			if (concurrentPromises.length === 0) {
				resolve(subP);
				return;
			}
			resolve(Promise.all([subP, ...concurrentPromises]).then(() => {}));
		});
	}
	batch.topics.add(topic);
	entry.subscription = {
		phase: "batch-queued",
		promise: batch.promise
	};
	return batch.promise;
};
const joinRoom = /*@__PURE__*/ createTopicStrategy({
	init: (config) => getRelays(config, defaultRelayUrls, defaultRedundancy).map((url) => {
		const client = relayManager.register(url, () => mqtt.connect(url, {
			queueQoSZero: false,
			timerVariant: "native",
			resubscribe: false
		}));
		const session = getClientSession(client);
		session.warnOnFailure = config.relayConfig?.warnOnRelayFailure !== false;
		if (!session.listenersAttached) {
			session.listenersAttached = true;
			client.on("message", (topic, buffer) => {
				const payload = buffer.toString();
				session.topics[topic]?.handlers.forEach((handler) => void handler(topic, payload));
			}).on("connect", () => {
				const topics = Object.keys(session.topics).filter((topic) => (session.topics[topic]?.refs ?? 0) > 0);
				runSubscribeBatch(client, session, topics, true);
			}).on("error", (err) => logClientError(session, err));
		}
		if (client.connected) return relayManager.lease(client, Promise.resolve(client));
		let initialSettled = false;
		const { promise: initialFailureP, resolve: resolveInitialFailure } = Promise.withResolvers();
		const settleInitial = (err) => {
			if (initialSettled) return;
			initialSettled = true;
			client.off("error", onInitialError);
			client.off("close", onInitialClose);
			resolveInitialFailure(err);
		};
		const onInitialError = (err) => settleInitial(err);
		const onInitialClose = () => settleInitial(mkErr(`MQTT connection failed: ${url}`));
		client.once("error", onInitialError);
		client.once("close", onInitialClose);
		const readyP = new Promise((resolve) => {
			const onConnect = () => {
				session.onEndCleanups.delete(detachConnect);
				settleInitial(null);
				resolve(client);
			};
			const detachConnect = () => {
				client.off("connect", onConnect);
				settleInitial(mkErr(`MQTT connection closed: ${url}`));
			};
			session.onEndCleanups.add(detachConnect);
			client.once("connect", onConnect);
		});
		readyP[socketInitialFailureSymbol] = () => initialFailureP;
		return relayManager.lease(client, readyP);
	}),
	subscribeTopic: (client, topic, onMessage, context) => {
		const session = getClientSession(client);
		const entry = session.topics[topic] ??= {
			handlers: /* @__PURE__ */ new Set(),
			refs: 0,
			announcement: null,
			subscription: { phase: "local-only" }
		};
		const topicHandler = (receivedTopic, data) => onMessage(receivedTopic, data);
		entry.handlers.add(topicHandler);
		entry.refs += 1;
		const cleanup = () => {
			if (!entry.handlers.delete(topicHandler)) return;
			entry.refs = Math.max(0, entry.refs - 1);
			if (entry.refs > 0) return;
			entry.announcement = null;
			switch (entry.subscription.phase) {
				case "local-only":
				case "batch-queued":
				case "failed":
					if (session.topics[topic] === entry) delete session.topics[topic];
					return;
				case "subscribed":
					if (session.topics[topic] === entry) delete session.topics[topic];
					if (!client.disconnecting && !session.ended) client.unsubscribe(topic);
					return;
				case "subscribing": return;
				default: unreachable(entry.subscription);
			}
		};
		return context.kind === "root" ? Promise.all([ensureSubscribed(client, session, context.selfTopic), ensureSubscribed(client, session, topic)]).then(() => cleanup) : cleanup;
	},
	publishTopic: (client, topic, msg, { kind }) => {
		const payload = typeof msg === "string" ? msg : toJson(msg);
		if (kind === "announce") {
			const entry = getClientSession(client).topics[topic];
			if (entry && entry.refs > 0) entry.announcement = payload;
		}
		if (client.connected) client.publish(topic, payload);
	}
});
const getRelaySockets = () => relayManager.getSockets();
const defaultRelayUrls = [
	"wss://broker.emqx.io:8084/mqtt",
	"wss://public:public@public.cloud.shiftr.io",
	"wss://broker.hivemq.com:8884/mqtt",
	"wss://test.mosquitto.org:8081/mqtt"
];

export { clearUserIdentity, createUserIdentity, defaultRelayUrls, exportUserIdentity, getRelaySockets, importUserIdentity, joinRoom, roles, scale };