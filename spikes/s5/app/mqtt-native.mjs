import mqtt from "../vendor/mqtt.js";

/** Spike S5: MQTT.js with native timers, so that it starts no `blob:` worker. */
export default {
	connect: (url, options) =>
		mqtt.connect(url, { ...options, timerVariant: "native" }),
};
