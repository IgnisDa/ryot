import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { render } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, ManagedRuntime } from "effect";

import { ThemeController } from "#/modules/theme/controller";
import type { ThemePreference } from "#/modules/theme/preference";
import { createThemeStore } from "#/modules/theme/store";
import { makeTestThemeStore } from "#/modules/theme/store.test-store";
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
				const view = render(<ThemeController theme={theme} runtime={runtime} />);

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
				render(<ThemeController theme={theme} runtime={runtime} />);

				theme.setOverride("dark");
				yield* Effect.yieldNow;
				theme.setOverride(null);
				yield* Effect.yieldNow;
				expect(persisted).toEqual(["light"]);
			}),
		testTimeout,
	);
});
