import { Effect } from "effect";
import { useEffect, useSyncExternalStore } from "react";

import type { createBottomBarStore } from "#/modules/theme/bottom-bar";
import type { ThemeStore } from "#/modules/theme/store";
import type { SystemBarsAppearance } from "#/modules/theme/system-bars";
import { systemBarsAppearance } from "#/modules/theme/system-bars";
import { ClientStorage } from "#/persistence/storage";

type ThemeControllerRuntime = {
	readonly runPromise: <A, E>(
		effect: Effect.Effect<A, E, ClientStorage>,
		options?: Effect.RunOptions,
	) => Promise<A>;
};

export function ThemeController(props: {
	readonly theme: ThemeStore;
	readonly runtime: ThemeControllerRuntime;
	readonly bottomBar: ReturnType<typeof createBottomBarStore>;
	readonly paintSystemBars: (appearance: SystemBarsAppearance) => Effect.Effect<void>;
}) {
	const mode = useSyncExternalStore(
		props.theme.subscribe,
		() => props.theme.getSnapshot().resolvedMode,
	);
	const bottomBarShown = useSyncExternalStore(props.bottomBar.subscribe, props.bottomBar.isShown);
	const preference = useSyncExternalStore(
		props.theme.subscribe,
		props.theme.getPreference,
		props.theme.getPreference,
	);

	useEffect(() => {
		void props.runtime.runPromise(
			Effect.flatMap(ClientStorage, (storage) => storage.setThemePreference(preference)),
		);
	}, [preference, props.runtime]);

	const { runtime, paintSystemBars } = props;
	useEffect(() => {
		void runtime.runPromise(paintSystemBars(systemBarsAppearance(mode, bottomBarShown)));
	}, [mode, bottomBarShown, paintSystemBars, runtime]);

	return null;
}
