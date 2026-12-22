import { Effect } from "effect";
import { browser } from "wxt/browser";

const IDLE_SECONDS = 60;

/**
 * Whether someone is using the computer. Nobody touches it while browser tests run, so their build
 * takes the person to be there.
 */
export const inputState =
	import.meta.env.MODE === "e2e"
		? Effect.succeed("active" as const)
		: Effect.tryPromise(() => browser.idle.queryState(IDLE_SECONDS));

export const watchInput = (changed: () => void) => {
	browser.idle.setDetectionInterval(IDLE_SECONDS);
	browser.idle.onStateChanged.addListener(changed);
};
