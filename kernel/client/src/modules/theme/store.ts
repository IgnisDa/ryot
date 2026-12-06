import type { PluginThemeSnapshot } from "@ryot-app/plugin-client-contract";
import { createListeners } from "@ryot-app/ts-utils/listeners";

import {
	applyThemePreference,
	resolveTheme,
	type ThemePreference,
	type ThemeRoot,
} from "#/modules/theme/preference";

export type ThemeStore = {
	readonly destroy: () => void;
	readonly getPreference: () => ThemePreference;
	readonly getSnapshot: () => PluginThemeSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
	readonly setPreference: (preference: ThemePreference) => void;
};

type ThemeMedia = {
	readonly matches: boolean;
	addEventListener(type: "change", listener: () => void): void;
	removeEventListener(type: "change", listener: () => void): void;
};

export function createThemeStore(
	initialPreference: ThemePreference,
	options: { readonly root?: ThemeRoot; readonly media?: ThemeMedia } = {},
): ThemeStore {
	const root = options.root ?? document.documentElement;
	const media = options.media ?? window.matchMedia("(prefers-color-scheme: dark)");
	const listeners = createListeners();
	let preference = initialPreference;
	let snapshot = resolveSnapshot();

	function resolveSnapshot(): PluginThemeSnapshot {
		applyThemePreference(root, preference);
		return { resolvedMode: resolveTheme(preference, media.matches ? "dark" : "light") };
	}

	function publish() {
		snapshot = resolveSnapshot();
		listeners.notify();
	}

	function handleMediaChange() {
		if (preference === "system") {
			publish();
		}
	}

	media.addEventListener("change", handleMediaChange);

	return {
		getSnapshot: () => snapshot,
		subscribe: listeners.subscribe,
		getPreference: () => preference,
		setPreference: (nextPreference) => {
			preference = nextPreference;
			publish();
		},
		destroy: () => {
			media.removeEventListener("change", handleMediaChange);
			listeners.clear();
		},
	};
}
