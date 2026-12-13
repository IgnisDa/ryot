import { describe, expect } from "bun:test";

import { PluginId, PluginPackageId, SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Duration, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import {
	actionDraftsKey,
	ClientStorage,
	clientStorageLayer,
	DeviceStorageAccessError,
	deviceStorageKey,
	DeviceStorageQuotaError,
	INTERFACE_LOCALE_KEY,
	pendingActionsKey,
	recentDestinationsKey,
	rememberedProviderKey,
	savedViewLayoutKey,
	SERVER_SELECTION_KEY,
	THEME_PREFERENCE_KEY,
} from "#/persistence/storage";
import { FakeBrowserStorage, fakeClientStorageLayer } from "#/persistence/storage.test-layer";

const unavailable = () => {
	throw new Error("storage unavailable");
};

const oneOrigin = ServerOrigin.make("https://one.example.com");
const twoOrigin = ServerOrigin.make("https://two.example.com");
const signedOut = { userId: "user-1", serverUrl: oneOrigin };
const pendingAction = {
	value: 72.4,
	optionId: "weight",
	idempotencyKey: "submission-1",
	occurredAt: "2026-12-13T08:00:00.000Z",
	submittedAt: "2026-12-13T08:00:00.000Z",
	pin: { configRevisionId: null, revisionId: "revision-1" },
	action: {
		operationSlug: "record-reading",
		installationId: "installation-1",
		packageId: PluginPackageId.make("test/readings"),
	},
};

describe("browser persistence", () => {
	layer(
		fakeClientStorageLayer({
			entries: [
				["unrelated", "keep"],
				[THEME_PREFERENCE_KEY, "dark"],
				["ryot:other-setting", "keep-too"],
			],
		}),
	)((test) => {
		test.effect(
			"changes and clears only the server selection",
			() => {
				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setServerSelection(oneOrigin);
					yield* service.setServerSelection(twoOrigin);
					expect(yield* service.getServerSelection).toBe(twoOrigin);
					yield* service.clearServerSelection;

					expect((yield* storage.values).has(SERVER_SELECTION_KEY)).toBe(false);
					expect(Object.fromEntries(yield* storage.values)).toEqual({
						unrelated: "keep",
						[THEME_PREFERENCE_KEY]: "dark",
						"ryot:other-setting": "keep-too",
					});
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"persists valid themes and defaults invalid values to system",
			() => {
				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setThemePreference("light");
					expect((yield* storage.values).get(THEME_PREFERENCE_KEY)).toBe("light");
					expect(yield* service.getThemePreference).toBe("light");
					yield* storage.seed(THEME_PREFERENCE_KEY, "sepia");
					expect(yield* service.getThemePreference).toBe("system");
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"remembers a regional interface locale, ignores malformed tags and forgets a cleared locale",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setInterfaceLocale("en-AU");
					expect(yield* service.getInterfaceLocale).toBe("en-AU");
					yield* storage.seed(INTERFACE_LOCALE_KEY, "en_au");
					expect(yield* service.getInterfaceLocale).toBeNull();
					yield* service.setInterfaceLocale("de");
					yield* service.setInterfaceLocale(null);
					expect((yield* storage.values).has(INTERFACE_LOCALE_KEY)).toBe(false);
				}),
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"partitions the last workspace by canonical server and user scope",
			() => {
				const secondUser = { userId: "user-2", serverUrl: oneOrigin };
				const secondServer = { userId: "user-1", serverUrl: twoOrigin };
				const firstScope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setLastWorkspace(firstScope, PluginId.make("fixture"));
					yield* service.setLastWorkspace(secondUser, PluginId.make("other"));
					yield* service.setLastWorkspace(secondServer, PluginId.make("items"));

					expect(
						(yield* storage.values).get('ryot:workspace:["https://one.example.com","user-1"]'),
					).toBe("fixture");
					expect(yield* service.getLastWorkspace(firstScope)).toBe<unknown>("fixture");
					expect(yield* service.getLastWorkspace(secondUser)).toBe<unknown>("other");
					expect(yield* service.getLastWorkspace(secondServer)).toBe<unknown>("items");
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"returns null for a missing last workspace",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					expect(yield* service.getLastWorkspace(scope)).toBeNull();
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"partitions saved-view layouts by server, user, and slug",
			() => {
				const firstScope = { userId: "user-1", serverUrl: oneOrigin };
				const secondUser = { userId: "user-2", serverUrl: oneOrigin };
				const secondServer = { userId: "user-1", serverUrl: twoOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setSavedViewLayout(firstScope, "items", "grid");
					yield* service.setSavedViewLayout(firstScope, "records", "list");
					yield* service.setSavedViewLayout(secondUser, "items", "table");
					yield* service.setSavedViewLayout(secondServer, "items", "list");

					expect(savedViewLayoutKey(firstScope, "items")).not.toBe(
						savedViewLayoutKey(firstScope, "records"),
					);
					expect(savedViewLayoutKey(firstScope, "items")).not.toBe(
						savedViewLayoutKey(secondUser, "items"),
					);
					expect(savedViewLayoutKey(firstScope, "items")).not.toBe(
						savedViewLayoutKey(secondServer, "items"),
					);
					expect((yield* storage.values).get(savedViewLayoutKey(firstScope, "items"))).toBe("grid");
					expect(yield* service.getSavedViewLayout(firstScope, "records")).toBe("list");
					expect(yield* service.getSavedViewLayout(secondUser, "items")).toBe("table");
					expect(yield* service.getSavedViewLayout(secondServer, "items")).toBe("list");
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"defaults missing and invalid saved-view layouts to grid",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					expect(yield* service.getSavedViewLayout(scope, "items")).toBe("grid");
					yield* storage.seed(savedViewLayoutKey(scope, "items"), "masonry");
					expect(yield* service.getSavedViewLayout(scope, "items")).toBe("grid");
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"roundtrips every valid saved-view layout",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					for (const layout of ["grid", "list", "table"] as const) {
						yield* service.setSavedViewLayout(scope, "items", layout);
						expect((yield* storage.values).get(savedViewLayoutKey(scope, "items"))).toBe(layout);
						expect(yield* service.getSavedViewLayout(scope, "items")).toBe(layout);
					}
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"partitions the remembered provider by server, user, and entity schema",
			() => {
				const firstScope = { userId: "user-1", serverUrl: oneOrigin };
				const secondUser = { userId: "user-2", serverUrl: oneOrigin };
				const secondServer = { userId: "user-1", serverUrl: twoOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setRememberedProvider(
						firstScope,
						"item",
						SandboxProviderId.make("provider-1"),
					);
					yield* service.setRememberedProvider(
						firstScope,
						"entry",
						SandboxProviderId.make("provider-2"),
					);
					yield* service.setRememberedProvider(
						secondUser,
						"item",
						SandboxProviderId.make("provider-3"),
					);
					yield* service.setRememberedProvider(
						secondServer,
						"item",
						SandboxProviderId.make("provider-4"),
					);

					expect(rememberedProviderKey(firstScope, "item")).not.toBe(
						rememberedProviderKey(firstScope, "entry"),
					);
					expect(rememberedProviderKey(firstScope, "item")).not.toBe(
						rememberedProviderKey(secondUser, "item"),
					);
					expect(rememberedProviderKey(firstScope, "item")).not.toBe(
						rememberedProviderKey(secondServer, "item"),
					);
					expect((yield* storage.values).get(rememberedProviderKey(firstScope, "item"))).toBe(
						"provider-1",
					);
					expect(yield* service.getRememberedProvider(firstScope, "entry")).toBe<unknown>(
						"provider-2",
					);
					expect(yield* service.getRememberedProvider(secondUser, "item")).toBe<unknown>(
						"provider-3",
					);
					expect(yield* service.getRememberedProvider(secondServer, "item")).toBe<unknown>(
						"provider-4",
					);
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"returns null when no provider is remembered for the entity schema",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					expect(yield* service.getRememberedProvider(scope, "item")).toBeNull();
					yield* service.setRememberedProvider(scope, "item", SandboxProviderId.make("provider-1"));
					expect(yield* service.getRememberedProvider(scope, "entry")).toBeNull();
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"partitions plugin values by server, user, plugin, and key",
			() => {
				const firstScope = { userId: "user-1", serverUrl: oneOrigin };
				const secondUser = { userId: "user-2", serverUrl: oneOrigin };
				const secondServer = { userId: "user-1", serverUrl: twoOrigin };
				const fixture = PluginId.make("fixture");
				const other = PluginId.make("other");

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.setDeviceStorageValue(firstScope, fixture, "order", { order: "aired" });
					yield* service.setDeviceStorageValue(firstScope, fixture, "other", 1);
					yield* service.setDeviceStorageValue(firstScope, other, "order", 2);
					yield* service.setDeviceStorageValue(secondUser, fixture, "order", 3);
					yield* service.setDeviceStorageValue(secondServer, fixture, "order", 4);

					expect(
						(yield* storage.values).get(
							'ryot:device-storage:["https://one.example.com","user-1","fixture","order"]',
						),
					).toBe('{"order":"aired"}');
					expect(yield* service.getDeviceStorageValue(firstScope, fixture, "order")).toEqual({
						order: "aired",
					});
					expect(yield* service.getDeviceStorageValue(firstScope, fixture, "other")).toBe(1);
					expect(yield* service.getDeviceStorageValue(firstScope, other, "order")).toBe(2);
					expect(yield* service.getDeviceStorageValue(secondUser, fixture, "order")).toBe(3);
					expect(yield* service.getDeviceStorageValue(secondServer, fixture, "order")).toBe(4);

					yield* service.removeDeviceStorageValue(firstScope, fixture, "order");
					expect(yield* service.getDeviceStorageValue(firstScope, fixture, "order")).toBeNull();
					expect(yield* service.getDeviceStorageValue(firstScope, fixture, "other")).toBe(1);
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"refuses a write past the plugin's device bound for that server and user",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };
				const secondUser = { userId: "user-2", serverUrl: oneOrigin };
				const fixture = PluginId.make("fixture");
				const other = PluginId.make("other");

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					yield* service.setDeviceStorageValue(scope, fixture, "a", "x".repeat(600_000));
					yield* service.setDeviceStorageValue(scope, fixture, "b", "x".repeat(440_000));
					const error = yield* Effect.flip(
						service.setDeviceStorageValue(scope, fixture, "c", "x".repeat(10_000)),
					);
					expect(error).toBeInstanceOf(DeviceStorageQuotaError);
					expect(yield* service.getDeviceStorageValue(scope, fixture, "c")).toBeNull();

					yield* service.setDeviceStorageValue(scope, fixture, "a", "y".repeat(600_000));
					yield* service.setDeviceStorageValue(scope, other, "c", "x".repeat(10_000));
					yield* service.setDeviceStorageValue(secondUser, fixture, "c", "x".repeat(10_000));
					expect(yield* service.getDeviceStorageValue(scope, fixture, "a")).toBe(
						"y".repeat(600_000),
					);
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"lets only one of two concurrent writes that together pass the bound through",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };
				const fixture = PluginId.make("fixture");

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const exits = yield* Effect.forEach(
						["a", "b"],
						(key) =>
							Effect.exit(service.setDeviceStorageValue(scope, fixture, key, "x".repeat(600_000))),
						{ concurrency: "unbounded" },
					);
					expect(exits.filter(Exit.isSuccess)).toHaveLength(1);
					expect(
						exits.flatMap((exit) => (Exit.isFailure(exit) ? [Cause.squash(exit.cause)] : [])),
					).toEqual([new DeviceStorageQuotaError()]);
				});
			},
			testTimeout,
		);
	});

	layer(
		fakeClientStorageLayer({
			entries: [
				[THEME_PREFERENCE_KEY, "dark"],
				[pendingActionsKey(signedOut), "[]"],
				[actionDraftsKey(signedOut), "[]"],
				[pendingActionsKey({ ...signedOut, userId: "user-10" }), "[]"],
				[deviceStorageKey(signedOut, PluginId.make("fixture"), "order"), "1"],
				[deviceStorageKey(signedOut, PluginId.make("other"), "order"), "2"],
				[
					deviceStorageKey({ ...signedOut, userId: "user-10" }, PluginId.make("fixture"), "order"),
					"3",
				],
				[
					deviceStorageKey(
						{ ...signedOut, serverUrl: twoOrigin },
						PluginId.make("fixture"),
						"order",
					),
					"4",
				],
			],
		}),
	)((test) => {
		test.effect(
			"clears device values, drafts, and unconfirmed actions only for the signed-out server and user",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					yield* service.clearAccountStorage(signedOut);

					expect(Object.fromEntries(yield* storage.values)).toEqual({
						[THEME_PREFERENCE_KEY]: "dark",
						[pendingActionsKey({ ...signedOut, userId: "user-10" })]: "[]",
						[deviceStorageKey(
							{ ...signedOut, userId: "user-10" },
							PluginId.make("fixture"),
							"order",
						)]: "3",
						[deviceStorageKey(
							{ ...signedOut, serverUrl: twoOrigin },
							PluginId.make("fixture"),
							"order",
						)]: "4",
					});
				}),
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"returns null for missing values and rejects malformed data without deleting it",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };
				const fixture = PluginId.make("fixture");

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					expect(yield* service.getDeviceStorageValue(scope, fixture, "order")).toBeNull();
					yield* storage.seed(deviceStorageKey(scope, fixture, "order"), "{not json");
					const error = yield* Effect.flip(service.getDeviceStorageValue(scope, fixture, "order"));
					expect(error).toBeInstanceOf(DeviceStorageAccessError);
					expect((yield* storage.values).get(deviceStorageKey(scope, fixture, "order"))).toBe(
						"{not json",
					);
				});
			},
			testTimeout,
		);
	});

	layer(
		fakeClientStorageLayer({
			getItem: () => {
				throw new Error("blocked read");
			},
			removeItem: () => {
				throw new Error("blocked remove");
			},
		}),
	)((test) => {
		test.effect(
			"reports plugin read and remove access errors",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };
				const fixture = PluginId.make("fixture");

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const readError = yield* Effect.flip(
						service.getDeviceStorageValue(scope, fixture, "order"),
					);
					const removeError = yield* Effect.flip(
						service.removeDeviceStorageValue(scope, fixture, "order"),
					);
					expect(readError).toBeInstanceOf(DeviceStorageAccessError);
					expect(removeError).toBeInstanceOf(DeviceStorageAccessError);
				});
			},
			testTimeout,
		);
	});

	layer(clientStorageLayer(undefined))((test) => {
		test.effect(
			"rejects plugin writes when browser storage is unavailable",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					const error = yield* Effect.flip(
						service.setDeviceStorageValue(
							{ userId: "user-1", serverUrl: oneOrigin },
							PluginId.make("fixture"),
							"order",
							1,
						),
					);
					expect(error).toBeInstanceOf(DeviceStorageAccessError);
				}),
			testTimeout,
		);
	});

	layer(
		fakeClientStorageLayer({
			setItem: () => {
				throw new DOMException("full", "QuotaExceededError");
			},
			entries: [
				[
					deviceStorageKey(
						{ userId: "user-1", serverUrl: oneOrigin },
						PluginId.make("fixture"),
						"order",
					),
					'"existing"',
				],
			],
		}),
	)((test) => {
		test.effect(
			"surfaces a rejected plugin value write as a quota failure",
			() => {
				const scope = { userId: "user-1", serverUrl: oneOrigin };

				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const error = yield* Effect.flip(
						service.setDeviceStorageValue(scope, PluginId.make("fixture"), "order", 1),
					);
					expect(error).toBeInstanceOf(DeviceStorageQuotaError);
					expect(
						yield* service.getDeviceStorageValue(scope, PluginId.make("fixture"), "order"),
					).toBe("existing");
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer({ entries: [[SERVER_SELECTION_KEY, "javascript:alert(1)"]] }))(
		(test) => {
			test.effect(
				"ignores a malformed persisted server selection",
				() => {
					return Effect.gen(function* () {
						const service = yield* ClientStorage;
						expect(yield* service.getServerSelection).toBeNull();
					});
				},
				testTimeout,
			);
		},
	);

	const recent = { icon: "list", group: "Go to", label: "Queue", href: "/v/k/queue" };
	const storageScope = { userId: "user-1", serverUrl: oneOrigin };

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"round-trips recent destinations and sidebar disclosure per workspace",
			() => {
				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					expect(yield* service.getRecentDestinations(storageScope)).toEqual([]);
					yield* service.setRecentDestinations(storageScope, [recent]);
					expect(yield* service.getRecentDestinations(storageScope)).toEqual([recent]);
					yield* storage.seed(recentDestinationsKey(storageScope), "{not json");
					expect(yield* service.getRecentDestinations(storageScope)).toEqual([]);

					expect(yield* service.getSidebarSectionExpanded(storageScope, "a", "views")).toBeNull();
					yield* service.setSidebarSectionExpanded(storageScope, "a", "views", false);
					yield* service.setSidebarSectionExpanded(storageScope, "b", "views", true);
					expect(yield* service.getSidebarSectionExpanded(storageScope, "a", "views")).toBe(false);
					expect(yield* service.getSidebarSectionExpanded(storageScope, "b", "views")).toBe(true);
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer({ getItem: unavailable, setItem: unavailable }))((test) => {
		test.effect(
			"degrades recents and sidebar disclosure when storage throws",
			() => {
				return Effect.gen(function* () {
					const service = yield* ClientStorage;
					expect(yield* service.getRecentDestinations(storageScope)).toEqual([]);
					yield* service.setRecentDestinations(storageScope, [recent]);
					expect(yield* service.getSidebarSectionExpanded(storageScope, "a", "views")).toBeNull();
					yield* service.setSidebarSectionExpanded(storageScope, "a", "views", true);
				});
			},
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"keeps unconfirmed actions per account until each is released",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					const otherUser = { ...signedOut, userId: "user-2" };
					const second = { ...pendingAction, value: 73, idempotencyKey: "submission-2" };
					expect(yield* service.retainPendingAction(signedOut, pendingAction)).toBe(true);
					expect(yield* service.retainPendingAction(signedOut, second)).toBe(true);
					expect(yield* service.retainPendingAction(signedOut, pendingAction)).toBe(true);
					expect(yield* service.getPendingActions(signedOut)).toEqual([second, pendingAction]);
					expect(yield* service.getPendingActions(otherUser)).toEqual([]);

					yield* service.releasePendingAction(signedOut, "submission-2");
					expect(yield* service.getPendingActions(signedOut)).toEqual([pendingAction]);
					yield* service.releasePendingAction(signedOut, "submission-1");
					expect((yield* storage.values).has(pendingActionsKey(signedOut))).toBe(false);

					yield* storage.seed(pendingActionsKey(signedOut), '[{"value":"heavy"}]');
					expect(yield* service.getPendingActions(signedOut)).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer())((test) => {
		test.effect(
			"keeps one short-lived draft per shortcut and account",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					const storage = yield* FakeBrowserStorage;
					const draft = { unit: "kg", value: "72.4", origin: "origin-1", shortcutId: "shortcut-1" };
					yield* service.keepActionDraft(signedOut, draft);
					yield* service.keepActionDraft(signedOut, { ...draft, value: "72.5" });
					yield* service.keepActionDraft(signedOut, { ...draft, shortcutId: "shortcut-2" });
					expect(yield* service.getActionDraft(signedOut, "shortcut-1")).toMatchObject({
						...draft,
						value: "72.5",
					});
					expect(
						yield* service.getActionDraft({ ...signedOut, userId: "user-2" }, "shortcut-1"),
					).toBeNull();

					yield* service.discardActionDraft(signedOut, "shortcut-2");
					expect(yield* service.getActionDraft(signedOut, "shortcut-2")).toBeNull();

					yield* TestClock.adjust(Duration.days(1));
					expect(yield* service.getActionDraft(signedOut, "shortcut-1")).toBeNull();
					yield* service.discardActionDraft(signedOut, "shortcut-1");
					expect((yield* storage.values).has(actionDraftsKey(signedOut))).toBe(false);
				}),
			testTimeout,
		);
	});

	layer(fakeClientStorageLayer({ setItem: unavailable }))((test) => {
		test.effect(
			"reports when an unconfirmed action cannot be kept",
			() =>
				Effect.gen(function* () {
					const service = yield* ClientStorage;
					expect(yield* service.retainPendingAction(signedOut, pendingAction)).toBe(false);
					expect(yield* service.getPendingActions(signedOut)).toEqual([]);
				}),
			testTimeout,
		);
	});
});
