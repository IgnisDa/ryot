import { Context, Effect, Layer } from "effect";

import { emptyDeviceState } from "#/modules/device/state";
import { type BrowserStorage, ClientStorage, clientStorageLayer } from "#/persistence/storage";

import { createPluginPermissions } from "./plugin-permissions";

export const makeClientStorageStub = (
	overrides: Partial<ClientStorage["Service"]> = {},
): ClientStorage["Service"] => ({
	remove: () => Effect.void,
	clearServerSelection: Effect.void,
	setDeviceState: () => Effect.void,
	keepActionDraft: () => Effect.void,
	setDocumentSent: () => Effect.void,
	saveDeletionProof: () => Effect.void,
	setServerSelection: () => Effect.void,
	setThemePreference: () => Effect.void,
	setInterfaceLocale: () => Effect.void,
	discardActionDraft: () => Effect.void,
	clearAccountStorage: () => Effect.void,
	dismissUpgradeNotice: () => Effect.void,
	releasePendingAction: () => Effect.void,
	deletionProofs: () => Effect.succeed([]),
	setDeviceStorageValue: () => Effect.void,
	getInterfaceLocale: Effect.succeed(null),
	setRecentDestinations: () => Effect.void,
	setRememberedProvider: () => Effect.void,
	getServerSelection: Effect.succeed(null),
	documentSent: () => Effect.succeed(false),
	getActionDraft: () => Effect.succeed(null),
	getPendingActions: () => Effect.succeed([]),
	removeDeviceStorageValue: () => Effect.void,
	permissions: createPluginPermissions(undefined),
	retainPendingAction: () => Effect.succeed(true),
	getRecentDestinations: () => Effect.succeed([]),
	getDeviceState: Effect.succeed(emptyDeviceState),
	getDeviceStorageValue: () => Effect.succeed(null),
	getRememberedProvider: () => Effect.succeed(null),
	getThemePreference: Effect.succeed("system" as const),
	getUpgradeNoticeDismissed: () => Effect.succeed(false),
	...overrides,
});

export const makeClientStorage = (overrides: Partial<ClientStorage["Service"]> = {}) =>
	Layer.succeed(ClientStorage, makeClientStorageStub(overrides));

export class FakeBrowserStorage extends Context.Service<
	FakeBrowserStorage,
	{
		readonly values: Effect.Effect<ReadonlyMap<string, string>>;
		readonly seed: (key: string, value: string) => Effect.Effect<void>;
	}
>()("@ryot-io/kernel-client/persistence/storage.test-layer/FakeBrowserStorage") {}

export const fakeClientStorageLayer = (
	options: {
		readonly getItem?: BrowserStorage["getItem"];
		readonly setItem?: BrowserStorage["setItem"];
		readonly removeItem?: BrowserStorage["removeItem"];
		readonly entries?: ReadonlyArray<readonly [string, string]>;
	} = {},
) =>
	Layer.unwrap(
		Effect.sync(() => {
			const values = new Map(options.entries);
			return Layer.merge(
				clientStorageLayer({
					get length() {
						return values.size;
					},
					key: (index) => Array.from(values.keys())[index] ?? null,
					getItem: options.getItem ?? ((key) => values.get(key) ?? null),
					removeItem: options.removeItem ?? ((key) => values.delete(key)),
					setItem: options.setItem ?? ((key, value) => values.set(key, value)),
				}),
				Layer.succeed(FakeBrowserStorage, {
					values: Effect.sync(() => new Map(values)),
					seed: (key, value) => Effect.sync(() => void values.set(key, value)),
				}),
			);
		}),
	);
