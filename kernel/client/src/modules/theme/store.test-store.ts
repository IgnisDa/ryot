import { createListeners } from "@ryot-app/ts-utils/listeners";

import type { ThemePreference } from "#/modules/theme/preference";
import type { ThemeStore } from "#/modules/theme/store";

export const makeTestThemeStore = (initial: ThemePreference): ThemeStore => {
	const listeners = createListeners();
	let preference = initial;
	return {
		destroy: () => undefined,
		subscribe: listeners.subscribe,
		getPreference: () => preference,
		getSnapshot: () => {
			throw new Error("not used");
		},
		setPreference: (next) => {
			preference = next;
			listeners.notify();
		},
	};
};
