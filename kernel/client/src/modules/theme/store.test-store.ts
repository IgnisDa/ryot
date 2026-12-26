import { createListeners } from "@ryot-io/ts-utils/listeners";

import type { ThemePreference } from "#/modules/theme/preference";
import type { ThemeStore } from "#/modules/theme/store";

export const makeTestThemeStore = (initial: ThemePreference): ThemeStore => {
	const listeners = createListeners();
	let preference = initial;
	return {
		destroy: () => undefined,
		setOverride: () => undefined,
		subscribe: listeners.subscribe,
		getPreference: () => preference,
		setPreference: (next) => {
			preference = next;
			listeners.notify();
		},
		getSnapshot: () => ({ resolvedMode: preference === "dark" ? "dark" : "light" }),
	};
};
