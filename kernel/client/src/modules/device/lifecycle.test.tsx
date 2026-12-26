import { expect } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { PluginNavigationTarget } from "@ryot-io/plugin-client-contract";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { ServerOrigin } from "#/api/origin";
import { DeviceScope, ReturnShortcutBar } from "#/modules/device/lifecycle";
import { noopDevicePlatform } from "#/modules/device/platform.test-layer";
import { DevicePlatform, DeviceService } from "#/modules/device/service";
import { type DeviceState, emptyDeviceState } from "#/modules/device/state";
import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { makeClientStorage } from "#/persistence/storage.test-layer";

const storage = (read: () => DeviceState, write: (state: DeviceState) => void) =>
	makeClientStorage({
		getDeviceState: Effect.sync(read),
		setDeviceState: (state) => Effect.sync(() => write(state)),
	});

it.live(
	"does not cancel alerts when navigation replaces an equivalent scope object",
	() =>
		Effect.gen(function* () {
			let stored: DeviceState = emptyDeviceState;
			const cancelled: number[] = [];
			const platform = Layer.succeed(DevicePlatform, {
				...noopDevicePlatform,
				schedule: () => Effect.succeed({ status: "scheduled" }),
				cancel: (id) =>
					Effect.sync(() => {
						cancelled.push(id);
					}),
			});
			const runtime = ManagedRuntime.make(
				DeviceService.layer.pipe(
					Layer.provide(platform),
					Layer.provide(
						storage(
							() => stored,
							(state) => (stored = state),
						),
					),
				),
			);
			const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://one.test") };
			const pluginId = PluginId.make("other");
			const packageId = PluginPackageId.make("ryot/other");
			const contributors = [
				{
					pluginId,
					packageId,
					kind: "plugin",
					contentHash: "hash",
					revisionId: "revision",
					installationId: "installation-1",
				},
			] as const;
			const catalog = [
				{ installationId: "installation-1", capabilities: ["scheduled-alerts"] },
			] as const;
			const view = render(
				<DeviceScope
					scope={scope}
					catalog={catalog}
					runtime={runtime}
					navigation={{ open: () => {}, hrefOf: () => undefined }}
				/>,
			);
			try {
				yield* runtime
					.runSync(DeviceService)
					.outcome(
						scope,
						contributors,
						"frame",
						true,
						{
							pluginId,
							body: "",
							key: "timer",
							audible: true,
							action: "schedule",
							title: "Timer complete",
							deadline: "2030-01-01T00:00:00.000Z",
							target: { packageId, search: "", path: "/editor", kind: "plugin-route" },
						},
						() => true,
					);
				view.rerender(
					<DeviceScope
						catalog={catalog}
						runtime={runtime}
						scope={{ ...scope }}
						navigation={{ open: () => {}, hrefOf: () => undefined }}
					/>,
				);
				expect(cancelled).toEqual([]);
				view.rerender(
					<DeviceScope
						catalog={catalog}
						runtime={runtime}
						scope={{ ...scope, userId: "user-2" }}
						navigation={{ open: () => {}, hrefOf: () => undefined }}
					/>,
				);
				expect(cancelled).toEqual([1]);
			} finally {
				cleanup();
				yield* runtime.disposeEffect;
			}
		}),
	testTimeout,
);

it.live(
	"restores return shortcuts only for their authenticated scope, hides them on their target, and clears them explicitly",
	() =>
		Effect.gen(function* () {
			let stored: DeviceState = emptyDeviceState;
			const platform = Layer.succeed(DevicePlatform, noopDevicePlatform);
			const makeRuntime = () =>
				ManagedRuntime.make(
					DeviceService.layer.pipe(
						Layer.provide(platform),
						Layer.provide(
							storage(
								() => stored,
								(state) => (stored = state),
							),
						),
					),
				);
			const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://one.test") };
			const pluginId = PluginId.make("other");
			const packageId = PluginPackageId.make("ryot/other");
			const contributors = [
				{
					pluginId,
					packageId,
					kind: "plugin",
					contentHash: "hash",
					revisionId: "revision",
					installationId: "installation-1",
				},
			] as const;
			const target: PluginNavigationTarget = {
				packageId,
				search: "",
				path: "/editor",
				kind: "plugin-route",
			};
			const first = makeRuntime();
			const service = first.runSync(DeviceService);
			yield* service.setScope(scope);
			yield* service.outcome(
				scope,
				contributors,
				"frame",
				true,
				{
					pluginId,
					action: "return-shortcut",
					shortcut: { target, label: { key: "shortcut.resume" } },
				},
				() => true,
			);
			yield* first.disposeEffect;
			const restored = makeRuntime();
			const restoredService = restored.runSync(DeviceService);
			yield* restoredService.setScope(scope);
			const navigations: PluginNavigationTarget[] = [];
			const view = render(
				<ReturnShortcutBar
					runtime={restored}
					safeAreaBottom={16}
					isCurrent={() => false}
					scope={{ ...scope, userId: "user-2" }}
					onNavigate={(to) => navigations.push(to)}
				/>,
				{
					wrapper: testI18nWrapper([testCatalog(pluginId, { "shortcut.resume": "Resume timer" })]),
				},
			);
			try {
				expect(view.queryByRole("button", { name: "Resume timer" })).toBeNull();
				view.rerender(
					<ReturnShortcutBar
						scope={scope}
						runtime={restored}
						safeAreaBottom={16}
						onNavigate={(to) => navigations.push(to)}
						isCurrent={(current) => current.kind === "plugin-route" && current.path === "/editor"}
					/>,
				);
				expect(view.queryByRole("button", { name: "Resume timer" })).toBeNull();
				view.rerender(
					<ReturnShortcutBar
						scope={scope}
						runtime={restored}
						safeAreaBottom={16}
						isCurrent={() => false}
						onNavigate={(to) => navigations.push(to)}
					/>,
				);
				yield* Effect.promise(() =>
					userEvent.setup().click(view.getByRole("button", { name: "Resume timer" })),
				);
				expect(navigations).toEqual([target]);
				view.unmount();
				yield* restoredService.outcome(
					scope,
					contributors,
					"frame",
					true,
					{ pluginId, shortcut: null, action: "return-shortcut" },
					() => true,
				);
				expect(stored.shortcuts).toEqual([]);
			} finally {
				cleanup();
				yield* restored.disposeEffect;
			}
		}),
	testTimeout,
);
