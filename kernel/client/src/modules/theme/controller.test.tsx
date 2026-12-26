import { describe, expect } from "bun:test";

import { palette, pineSurface } from "@ryot-io/brand";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { render } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, ManagedRuntime } from "effect";

import { createBottomBarStore } from "#/modules/theme/bottom-bar";
import { ThemeController } from "#/modules/theme/controller";
import type { ThemePreference } from "#/modules/theme/preference";
import { createThemeStore } from "#/modules/theme/store";
import { makeTestThemeStore } from "#/modules/theme/store.test-store";
import type { SystemBarsAppearance } from "#/modules/theme/system-bars";
import { makeClientStorage } from "#/persistence/storage.test-layer";

describe("ThemeController", () => {
	it.live(
		"renders nothing and persists a preference change made through the ThemeStore",
		() =>
			Effect.gen(function* () {
				const persisted: ThemePreference[] = [];
				const runtime = ManagedRuntime.make(
					makeClientStorage({
						setThemePreference: (preference) =>
							Effect.sync(() => {
								persisted.push(preference);
							}),
					}),
				);
				const theme = makeTestThemeStore("system");
				const view = render(
					<ThemeController
						theme={theme}
						runtime={runtime}
						bottomBar={createBottomBarStore()}
						paintSystemBars={() => Effect.void}
					/>,
				);

				expect(view.container.textContent).toBe("");

				theme.setPreference("dark");

				yield* Effect.yieldNow;
				expect(persisted).toEqual(["system", "dark"]);
			}),
		testTimeout,
	);

	it.live(
		"never persists an override",
		() =>
			Effect.gen(function* () {
				const persisted: ThemePreference[] = [];
				const runtime = ManagedRuntime.make(
					makeClientStorage({
						setThemePreference: (preference) =>
							Effect.sync(() => {
								persisted.push(preference);
							}),
					}),
				);
				const theme = createThemeStore("light", {
					root: { setAttribute: () => undefined, removeAttribute: () => undefined },
					media: {
						matches: false,
						addEventListener: () => undefined,
						removeEventListener: () => undefined,
					},
				});
				render(
					<ThemeController
						theme={theme}
						runtime={runtime}
						bottomBar={createBottomBarStore()}
						paintSystemBars={() => Effect.void}
					/>,
				);

				theme.setOverride("dark");
				yield* Effect.yieldNow;
				theme.setOverride(null);
				yield* Effect.yieldNow;
				expect(persisted).toEqual(["light"]);
			}),
		testTimeout,
	);

	it.live(
		"repaints the system bars with the theme and the tab bar",
		() =>
			Effect.gen(function* () {
				const painted: SystemBarsAppearance[] = [];
				const runtime = ManagedRuntime.make(makeClientStorage());
				const theme = makeTestThemeStore("light");
				const bottomBar = createBottomBarStore();
				render(
					<ThemeController
						theme={theme}
						runtime={runtime}
						bottomBar={bottomBar}
						paintSystemBars={(appearance) =>
							Effect.sync(() => {
								painted.push(appearance);
							})
						}
					/>,
				);

				const hide = bottomBar.show();
				yield* Effect.yieldNow;
				theme.setPreference("dark");
				yield* Effect.yieldNow;
				hide();
				yield* Effect.yieldNow;

				expect(painted).toEqual([
					{ mode: "light", top: palette.light.bg, bottom: palette.light.bg },
					{ mode: "light", top: palette.light.bg, bottom: pineSurface.light.bg ?? "" },
					{ mode: "dark", top: palette.dark.bg, bottom: pineSurface.dark.bg ?? "" },
					{ mode: "dark", top: palette.dark.bg, bottom: palette.dark.bg },
				]);
			}),
		testTimeout,
	);
});
