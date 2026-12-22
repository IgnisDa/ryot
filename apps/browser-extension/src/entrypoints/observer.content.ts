import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";

import type { PageFacts } from "../engine/page";
import type { PageMessage } from "../messages";
import { readPageFacts } from "../page/facts";
import { watchPlayback } from "../page/playback";

// An updated extension replaces this script, whose own messages then go nowhere.
const ignoreFailure = () => undefined;

const send = (message: typeof PageMessage.Type) =>
	void browser.runtime.sendMessage(message).catch(ignoreFailure);

const answer = (message: unknown, _sender: unknown, respond: (facts: PageFacts) => void) => {
	if (message === "read-page") {
		respond(readPageFacts(document));
	}
};

// Registered by the background once a person allows an integration, never by the manifest. It runs
// in every frame of every page, so it imports no library.
export default defineContentScript({
	registration: "runtime",
	main(context) {
		watchPlayback({
			page: document,
			now: () => Date.now(),
			signal: context.signal,
			report: (sample) => send({ sample, type: "playback" }),
		});
		if (window === window.top) {
			browser.runtime.onMessage.addListener(answer);
			context.onInvalidated(() => browser.runtime.onMessage.removeListener(answer));
		}
	},
});
