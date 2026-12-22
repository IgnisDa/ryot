import { browser } from "wxt/browser";

/** Every website, since a person's plugins decide which ones matter. Asked for on first use. */
export const observedOrigins = { origins: ["*://*/*"] };

export const canObserve = () => browser.permissions.contains(observedOrigins);
