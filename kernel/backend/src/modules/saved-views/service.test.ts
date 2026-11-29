import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-app/contract/auth-middleware";
import {
	type ListedSavedView,
	SavedViewBadRequest,
} from "@ryot-app/contract/modules/saved-views/schemas";
import { PluginId, SavedViewId, UserId } from "@ryot-app/contract/schema/brands";
import { UTC } from "@ryot-app/contract/schema/time-zone";
import { fixtureManifest } from "@ryot-app/contract/testing";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { column, document, field, rows, table } from "@ryot-app/ryotql";
import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { jsonValueEquals } from "@ryot-app/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref, Schema } from "effect";

import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { PluginCatalogInvalidator } from "#modules/plugins/catalog/events";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/auth";
import { makeAppConfigLayer } from "#testing/effect";
import type { MockOverrides } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { SavedViewsRepository } from "./repository";
import { SavedViewsService } from "./service";

const encodeSavedViewReferenceJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const user = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-id"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
} satisfies CurrentUserValue;

const entity = table("entity", "entity");
const dataSources = document({
	entities: rows(entity, {
		fields: [field("entityId", column(entity, "id")), field("name", column(entity, "name"))],
	}),
});
const baseView = {
	dataSources,
	revision: 0,
	sortOrder: 0,
	icon: "record",
	pluginId: null,
	slug: "my-view",
	name: "My View",
	isHidden: false,
	isBuiltin: false,
	defaultSortOrder: null,
	pluginInstallationId: null,
	id: SavedViewId.make("sv-id"),
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	renderer: { kind: "kernel", name: "results-table" },
	reference: { kind: "custom", savedViewId: SavedViewId.make("sv-id") },
	settings: {
		pageSize: 20,
		sourceName: "entities",
		rowKeyFields: ["entityId"],
		entityLink: { entityIdField: "entityId" },
		columns: [{ field: "name", label: "Name", displayKind: "text" }],
	},
} satisfies ListedSavedView & {
	readonly revision: number;
	readonly pluginId: null | string;
	readonly defaultSortOrder: null | number;
	readonly pluginInstallationId: null | string;
};

const pluginRenderer = {
	exportName: "summary",
	kind: "plugin" as const,
	pluginId: "fixture-plugin-id",
};
const pluginView = {
	...baseView,
	createdAt: null,
	updatedAt: null,
	dataSources: null,
	defaultSortOrder: 0,
	isBuiltin: true as const,
	renderer: pluginRenderer,
	settings: { title: "Fixture" },
	reference: {
		slug: baseView.slug,
		kind: "plugin" as const,
		pluginId: PluginId.make("fixture-plugin-id"),
	},
};
const pluginManifest = {
	...fixtureManifest(),
	client: {
		homeView: null,
		apiVersion: 1 as const,
		exports: {
			summary: {
				kind: "page" as const,
				entry: "client/summary.tsx",
				automaticEntityPresentations: false,
				settingsSchema: {
					unknownKeys: "strict" as const,
					fields: {
						title: {
							type: "string" as const,
							label: { key: "test.title" },
							description: "Summary title",
							validation: { required: true as const },
						},
					},
				},
			},
		},
	},
};
const hiddenView = { ...baseView, isHidden: true };

class SavedViewsCalls extends Context.Service<
	SavedViewsCalls,
	{
		readonly events: Effect.Effect<ReadonlyArray<string>>;
		readonly created: Effect.Effect<ReadonlyArray<unknown>>;
	}
>()("@ryot-app/kernel-backend/modules/saved-views/service.test/SavedViewsCalls") {}

const repositoryMock = Layer.mock(SavedViewsRepository);
const makeLayer = (options: {
	readonly repository: MockOverrides<typeof repositoryMock>;
	readonly availablePlugins?: ReadonlyArray<
		Effect.Success<
			ReturnType<PluginRuntimeResolver["Service"]["listPluginsAvailableToUser"]>
		>[number]
	>;
}) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const created = yield* Ref.make<ReadonlyArray<unknown>>([]);
			const events = yield* Ref.make<ReadonlyArray<string>>([]);
			const record = (event: string) => Ref.update(events, (all) => [...all, event]);
			const { create, updateCustom } = options.repository;
			return SavedViewsService.layer.pipe(
				Layer.provideMerge(
					Layer.mergeAll(
						Layer.effectDiscard(
							Effect.flatMap(DatabaseSession, (session) =>
								session.run((db) =>
									db
										.insert(tables.user)
										.values({ id: user.id, name: user.name, email: user.email }),
								),
							),
						).pipe(Layer.provideMerge(isolatedDatabaseLayer("saved_views_test"))),
						repositoryMock({
							customSlugExists: () => Effect.succeed(false),
							...options.repository,
							...(create && {
								create: (userId, input) =>
									record("create").pipe(
										Effect.andThen(Ref.update(created, (all) => [...all, input])),
										Effect.andThen(create(userId, input)),
									),
							}),
							...(updateCustom && {
								updateCustom: (...args) =>
									record("update").pipe(Effect.andThen(updateCustom(...args))),
							}),
						}),
						Layer.mock(PluginInstallationRepository)({
							listForUser: () => Effect.succeed([]),
							clearHomeSavedViewReferences: (_userId, reference) =>
								encodeSavedViewReferenceJson(reference).pipe(
									Effect.orDie,
									Effect.flatMap((json) => record(`clear:${json}`)),
								),
						}),
						Layer.succeed(PluginCatalogInvalidator, {
							all: Effect.void,
							user: () => record("invalidate"),
						}),
						Layer.mock(PluginRepository)({ lockIngestionShared: () => Effect.void }),
						Layer.mock(PluginRuntimeResolver)({
							listPluginsAvailableToUser: () =>
								Effect.succeed([...(options.availablePlugins ?? [])]),
						}),
						Layer.succeed(SavedViewsCalls, { events: Ref.get(events), created: Ref.get(created) }),
					),
				),
			);
		}),
	);

layer(
	makeLayer({
		repository: {
			create: () => Effect.succeed({ id: SavedViewId.make("plugin-copy-id") }),
			findByReference: (_userId, reference) =>
				Effect.succeed(jsonValueEquals(reference, pluginView.reference) ? pluginView : null),
		},
		availablePlugins: [
			{
				scope: "system",
				health: "ready",
				isHidden: false,
				clientImports: [],
				ownerUserId: null,
				compiledHashes: {},
				id: "fixture-plugin-id",
				manifest: pluginManifest,
				contentHash: "source-hash",
				pluginRevisionId: "fixture-revision",
				pluginConfigRevisionId: "fixture-config",
				installationId: "fixture-installation-id",
				packageId: pluginManifest.metadata.packageId,
			},
		],
	}).pipe(Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"clones a validated plugin-rendered builtin with its stable runtime reference",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				const calls = yield* SavedViewsCalls;
				const cloned = yield* service.clone(user, pluginView.reference);
				expect(cloned).toEqual({ id: SavedViewId.make("plugin-copy-id") });
				expect(yield* calls.created).toMatchObject([
					{ renderer: pluginRenderer, settings: { title: "Fixture" } },
				]);
				expect(yield* calls.events).toEqual(["create", "invalidate"]);
			}),
		testTimeout,
	);
});

const copiedView = {
	...baseView,
	slug: "my-view-copy",
	name: kernelMessage("saved-views.copy-name", { name: "My View" }),
	reference: { kind: "custom" as const, savedViewId: SavedViewId.make("copied-view") },
};

const cloneLayer = () =>
	makeLayer({
		repository: {
			create: () => Effect.succeed({ id: SavedViewId.make("copy-id") }),
			findByReference: (_userId, reference) =>
				Effect.succeed(
					[baseView, copiedView].find((view) => jsonValueEquals(reference, view.reference)) ?? null,
				),
		},
	}).pipe(Layer.provide(makeAppConfigLayer()));

layer(cloneLayer())((test) => {
	test.effect(
		"keeps a single copy marker when cloning a copy",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				yield* service.clone(user, copiedView.reference);
				expect(yield* (yield* SavedViewsCalls).created).toMatchObject([
					{ name: copiedView.name, slug: "my-view-copy-copy" },
				]);
			}),
		testTimeout,
	);
});

layer(cloneLayer())((test) => {
	test.effect(
		"clones renderer settings and data sources without copying source code",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				const cloned = yield* service.clone(user, baseView.reference);
				expect(cloned).toEqual({ id: SavedViewId.make("copy-id") });
				expect(yield* (yield* SavedViewsCalls).created).toMatchObject([
					{
						slug: "my-view-copy",
						renderer: baseView.renderer,
						settings: baseView.settings,
						dataSources: baseView.dataSources,
						name: kernelMessage("saved-views.copy-name", { name: "My View" }),
					},
				]);
			}),
		testTimeout,
	);
});

const calendarView = {
	...baseView,
	settings: {},
	createdAt: null,
	updatedAt: null,
	slug: "calendar",
	icon: "calendar",
	dataSources: null,
	defaultSortOrder: 0,
	isBuiltin: true as const,
	name: { namespace: "kernel", key: "test.calendar" },
	reference: { slug: "calendar", kind: "kernel" as const },
	renderer: { kind: "kernel" as const, name: "calendar" as const },
};

layer(
	makeLayer({
		repository: {
			lockCustom: () => Effect.succeed(baseView),
			findByReference: () => Effect.succeed(pluginView),
			create: () => Effect.die("An unavailable renderer must not be saved"),
			updateCustom: () => Effect.die("An unavailable renderer must not be saved"),
		},
	}).pipe(Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"rejects unavailable plugin renderers before create, update, or clone writes",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				const config = {
					dataSources: null,
					renderer: pluginRenderer,
					settings: { title: "Fixture" },
				};
				for (const operation of [
					service.create(user, { ...config, icon: "record", name: "Plugin view" }),
					service.update(user, baseView.reference, { ...config, isHidden: false }),
					service.clone(user, pluginView.reference),
				]) {
					assertExitFails(
						yield* Effect.exit(operation),
						new SavedViewBadRequest({ reason: { code: "renderer-not-found" } }),
					);
				}
				const calls = yield* SavedViewsCalls;
				expect(yield* calls.created).toEqual([]);
				expect(yield* calls.events).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		repository: {
			create: () => Effect.succeed({ id: SavedViewId.make("calendar-copy-id") }),
			findByReference: (_userId, reference) =>
				Effect.succeed(jsonValueEquals(reference, calendarView.reference) ? calendarView : null),
		},
	}).pipe(Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"refuses to clone the kernel calendar and creates no custom view",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				const exit = yield* Effect.exit(service.clone(user, calendarView.reference));
				assertExitFails(
					exit,
					new SavedViewBadRequest({ reason: { code: "settings-incompatible" } }),
				);
				const calls = yield* SavedViewsCalls;
				expect(yield* calls.created).toEqual([]);
				expect(yield* calls.events).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		repository: {
			lockCustom: () => Effect.succeed(baseView),
			findByReference: () => Effect.succeed(baseView),
			updateCustom: () => Effect.succeed({ id: baseView.id }),
		},
	}).pipe(Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"clears home references when disabling a saved view",
		() =>
			Effect.gen(function* () {
				const service = yield* SavedViewsService;
				const updated = yield* service.update(user, baseView.reference, {
					isHidden: true,
					icon: baseView.icon,
					name: baseView.name,
				});
				expect(updated).toEqual({ id: baseView.id });
				expect(yield* (yield* SavedViewsCalls).events).toEqual([
					"update",
					`clear:${yield* encodeSavedViewReferenceJson(baseView.reference)}`,
					"invalidate",
				]);
			}),
		testTimeout,
	);
});

const hiddenViewRepository = {
	lockCustom: () => Effect.succeed(hiddenView),
	findByReference: () => Effect.succeed(hiddenView),
	updateCustom: () => Effect.succeed({ id: baseView.id }),
};

layer(makeLayer({ repository: hiddenViewRepository }).pipe(Layer.provide(makeAppConfigLayer())))(
	(test) => {
		test.effect(
			"reveals a hidden view without building its composition",
			() =>
				Effect.gen(function* () {
					const service = yield* SavedViewsService;
					const updated = yield* service.update(user, baseView.reference, {
						isHidden: false,
						icon: baseView.icon,
						name: baseView.name,
					});
					expect(updated).toEqual({ id: baseView.id });
					expect(yield* (yield* SavedViewsCalls).events).toEqual(["update", "invalidate"]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ repository: hiddenViewRepository }).pipe(Layer.provide(makeAppConfigLayer())))(
	(test) => {
		test.effect(
			"updates a hidden view without preparing its renderer",
			() =>
				Effect.gen(function* () {
					const updated = yield* (yield* SavedViewsService).update(user, baseView.reference, {
						isHidden: true,
						icon: baseView.icon,
						name: "Renamed View",
					});
					expect(updated).toEqual({ id: baseView.id });
					expect(yield* (yield* SavedViewsCalls).events).toEqual([
						"update",
						`clear:${yield* encodeSavedViewReferenceJson(baseView.reference)}`,
						"invalidate",
					]);
				}),
			testTimeout,
		);
	},
);

const assetPluginManifest = {
	...pluginManifest,
	client: {
		...pluginManifest.client,
		exports: {
			summary: {
				...pluginManifest.client.exports.summary,
				settingsSchema: {
					...pluginManifest.client.exports.summary.settingsSchema,
					fields: {
						...pluginManifest.client.exports.summary.settingsSchema.fields,
						image: managedAssetProperty,
					},
				},
			},
		},
	},
};

layer(
	makeLayer({
		repository: { create: () => Effect.die("create must not be reached") },
		availablePlugins: [
			{
				scope: "system",
				health: "ready",
				isHidden: false,
				clientImports: [],
				ownerUserId: null,
				compiledHashes: {},
				id: "fixture-plugin-id",
				contentHash: "source-hash",
				manifest: assetPluginManifest,
				pluginRevisionId: "fixture-revision",
				pluginConfigRevisionId: "fixture-config",
				installationId: "fixture-installation-id",
				packageId: assetPluginManifest.metadata.packageId,
			},
		],
	}).pipe(Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"rejects saved view settings that reference another user's managed asset",
		() =>
			Effect.gen(function* () {
				const foreign = yield* insertManagedAsset(UserId.make("saved-view-asset-foreign"));
				assertExitFails(
					yield* Effect.exit(
						(yield* SavedViewsService).create(user, {
							icon: "record",
							dataSources: null,
							name: "Asset view",
							renderer: pluginRenderer,
							settings: { image: foreign, title: "Fixture" },
						}),
					),
					new SavedViewBadRequest({ reason: { code: "asset-forbidden" } }),
				);
				expect(yield* (yield* SavedViewsCalls).created).toEqual([]);
			}),
		testTimeout,
	);
});
