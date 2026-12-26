import { Effect } from "effect";
import { browser } from "wxt/browser";

/** Every website, since a person's plugins decide which ones matter. Asked for on first use. */
export const observedOrigins = { origins: ["*://*/*"] };

export const canObserve = () => browser.permissions.contains(observedOrigins);

/** Gives the grant back. The browser refuses when it comes from the manifest or a policy. */
export const forgetWebsites = Effect.tryPromise(() =>
	browser.permissions.remove(observedOrigins),
).pipe(Effect.ignore);
