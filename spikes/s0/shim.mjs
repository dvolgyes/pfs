/**
 * Spike S0: stand-ins for the two Trystero factories, so that an upstream adapter build exports its adapter object
 * and not a finished `joinRoom`. `createTopicStrategy` is the mapping of @trystero-p2p/core 0.27.0
 * `topic-strategy.mjs` without its final `createStrategy` call.
 */

export const createStrategy = (adapter) => adapter;

const topicContext = (context, kind, rootTopic, selfTopic) => ({
	kind,
	appId: context.appId,
	roomId: context.roomId,
	rootTopic,
	selfTopic,
	peerId: context.peerId,
});

export const createTopicStrategy = ({
	defaultConfig,
	steadyAnnounceIntervalMs = 60_000,
	reannounceOnDisconnect = true,
	init,
	subscribeTopic,
	publishTopic,
}) => ({
	...(defaultConfig === undefined ? {} : { defaultConfig }),
	init,
	subscribe: async (
		relay,
		rootTopic,
		selfTopic,
		onMessage,
		_getOffers,
		context,
	) => {
		let closed = false;
		const signalPeer = (peerTopic, signal) => {
			if (closed) return;
			Promise.resolve()
				.then(() =>
					publishTopic(
						relay,
						peerTopic,
						signal,
						topicContext(context, "signal", rootTopic, selfTopic),
					),
				)
				.catch(() => {});
		};
		const forward = (topic, msg) => {
			if (!closed) return onMessage(topic, msg, signalPeer);
		};
		const selfCleanup = await subscribeTopic(
			relay,
			selfTopic,
			forward,
			topicContext(context, "self", rootTopic, selfTopic),
		);
		const rootCleanup = await Promise.resolve()
			.then(() =>
				subscribeTopic(
					relay,
					rootTopic,
					forward,
					topicContext(context, "root", rootTopic, selfTopic),
				),
			)
			.catch((err) => {
				closed = true;
				selfCleanup();
				throw err;
			});
		return () => {
			if (closed) return;
			closed = true;
			selfCleanup();
			rootCleanup();
		};
	},
	announce: async (relay, rootTopic, selfTopic, context) => {
		const result = await publishTopic(
			relay,
			rootTopic,
			{ peerId: context.peerId },
			topicContext(context, "announce", rootTopic, selfTopic),
		);
		if (typeof result === "number") return result;
		if (typeof result === "object" && result !== null) {
			if ("stopAnnouncing" in result) return result;
			return {
				nextAnnounceMs: result.nextAnnounceMs ?? steadyAnnounceIntervalMs,
				reannounceOnDisconnect:
					result.reannounceOnDisconnect ?? reannounceOnDisconnect,
			};
		}
		return { nextAnnounceMs: steadyAnnounceIntervalMs, reannounceOnDisconnect };
	},
});
