import { expect } from "bun:test";

import {
	builtinSavedViewId,
	definitionKey,
	definitionOwner,
} from "@ryot-io/contract/modules/plugins/references";
import type { AuthoredResultsTableSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import {
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import {
	aggregate,
	and,
	ascending,
	column,
	count,
	eq,
	field,
	include,
	join,
	measure,
	pluginId,
	rows,
	schemaOwnerJoin,
	table,
} from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { anyOf, arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq as dbEq, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { seedKernelDefinitions } from "#modules/definitions/test-support";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { persistPluginPackage } from "#modules/plugins/store.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLEngine } from "./engine";
import { RyotQLService } from "./service";

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	RyotQLEngine.layer,
).pipe(Layer.provideMerge(revisionDatabaseLayer));
const owner = UserId.make("owner");

const namespacePackage = (version = "v1", packageId = testPluginPackageId()) => {
	const value = revisionPackage("whiskey", version, "bottle", packageId);
	const entity = table("entity", "entity");
	return {
		...value,
		manifest: {
			...value.manifest,
			importSources: [
				{
					slug: "import",
					name: { key: "test.import" },
					workflowSlug: "whiskey-flow",
					description: { key: "test.import" },
					inputSchema: { fields: {}, unknownKeys: "strict" as const },
				},
			],
			integrationProviders: [
				{
					slug: "catalog",
					lot: "yank" as const,
					name: { key: "test.catalog" },
					scriptSlug: "whiskey.workflow",
					settingsSchema: { fields: {} },
					description: { key: "test.catalog" },
				},
			],
			savedViews: [
				{
					icon: "box",
					sortOrder: 0,
					slug: "all-bottles",
					name: { key: "test.all-bottles" },
					renderer: { kind: "kernel", name: "results-table" } as const,
					dataSources: {
						queries: { bottles: rows(entity, { fields: [field("id", column(entity, "id"))] }) },
					},
					settings: {
						pageSize: 20,
						entityLink: null,
						rowKeyFields: ["id"],
						sourceName: "bottles",
						columns: [{ field: "id", displayKind: "text", label: { key: "test.id" } }],
					} satisfies AuthoredResultsTableSavedViewSettings,
				},
			],
		},
	};
};

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"loads complete generated migrations and keeps kernel and matching package definition joins independent",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const service = yield* RyotQLService;
				const packageA = namespacePackage();
				const bottle = packageA.manifest.entitySchemas[0];
				assert(bottle);
				const a = yield* installRevisionPackage({
					...packageA,
					manifest: {
						...packageA.manifest,
						entitySchemas: [bottle, { ...bottle, slug: "distillery" }],
					},
				});
				const b = yield* installRevisionPackage(namespacePackage(), owner);
				const unicodeUser = "user:🍾";
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: unicodeUser, name: "Unicode", email: "unicode@example.test" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.pluginInstallation)
						.values({
							health: "ready",
							userId: unicodeUser,
							pluginId: a.pluginId,
							id: "unicode-installation",
						}),
				);
				const kernel = kernelDefinitionSource();
				yield* seedKernelDefinitions({
					...kernel,
					entitySchemas: [
						...kernel.entitySchemas,
						{
							icon: "box",
							pluginId: null,
							slug: "bottle",
							propertiesSchema: { fields: {} },
							name: { key: "test.kernel-bottle" },
							eventSchemas: [
								{
									pluginId: null,
									slug: "changed",
									name: { key: "test.changed" },
									propertiesSchema: { fields: {} },
								},
							],
						},
					],
				});
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: "a", name: "A", entitySchemaSlug: "bottle", entitySchemaPluginId: a.pluginId },
						{
							id: "a-distillery",
							name: "Distillery",
							entitySchemaSlug: "distillery",
							entitySchemaPluginId: a.pluginId,
						},
						{
							id: "b",
							name: "B",
							userId: owner,
							entitySchemaSlug: "bottle",
							entitySchemaPluginId: b.pluginId,
						},
						{
							id: "kernel",
							userId: owner,
							name: "Kernel",
							entitySchemaSlug: "bottle",
							entitySchemaPluginId: null,
						},
					]),
				);
				yield* session.run((db) =>
					db.insert(tables.event).values([
						{
							id: "a-event",
							entityId: "a",
							userId: owner,
							occurredAt: new Date(0),
							eventSchemaSlug: "changed",
							eventSchemaPluginId: a.pluginId,
						},
						{
							userId: owner,
							occurredAt: new Date(0),
							id: "a-distillery-event",
							entityId: "a-distillery",
							eventSchemaSlug: "changed",
							eventSchemaPluginId: a.pluginId,
						},
						{
							id: "b-event",
							entityId: "b",
							userId: owner,
							occurredAt: new Date(0),
							eventSchemaSlug: "changed",
							eventSchemaPluginId: b.pluginId,
						},
						{
							userId: owner,
							id: "kernel-event",
							entityId: "kernel",
							occurredAt: new Date(0),
							eventSchemaPluginId: null,
							eventSchemaSlug: "changed",
						},
					]),
				);
				const entity = table("entity", "entity");
				const definition = table("entitySchema", "definition");
				const event = table("event", "event");
				const eventDefinition = table("eventSchema", "eventDefinition");
				const response = yield* service.executeForUser(
					owner,
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: rows(entity, {
										fields: [
											field("id", column(entity, "id")),
											field("owner", column(definition, "pluginId")),
										],
										joins: [
											join(
												"inner",
												definition,
												and(
													eq(column(entity, "entitySchemaSlug"), column(definition, "slug")),
													schemaOwnerJoin(entity, "entitySchemaPluginId", definition, "pluginId"),
												),
											),
										],
									}),
									events: rows(event, {
										fields: [
											field("id", column(event, "id")),
											field("owner", column(eventDefinition, "pluginId")),
										],
										joins: [
											join("inner", entity, eq(column(event, "entityId"), column(entity, "id"))),
											join(
												"inner",
												eventDefinition,
												and(
													eq(column(event, "eventSchemaSlug"), column(eventDefinition, "slug")),
													eq(
														column(entity, "entitySchemaSlug"),
														column(eventDefinition, "entitySchemaSlug"),
													),
													schemaOwnerJoin(
														event,
														"eventSchemaPluginId",
														eventDefinition,
														"pluginId",
													),
													schemaOwnerJoin(
														entity,
														"entitySchemaPluginId",
														eventDefinition,
														"pluginId",
													),
												),
											),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				expect(response.data["entities"]).toMatchObject({
					items: [
						{ id: "a", owner: a.pluginId },
						{ owner: a.pluginId, id: "a-distillery" },
						{ id: "b", owner: b.pluginId },
						{ owner: null, id: "kernel" },
					],
				});
				expect(response.data["events"]).toMatchObject({
					items: [
						{ owner: a.pluginId, id: "a-distillery-event" },
						{ id: "a-event", owner: a.pluginId },
						{ id: "b-event", owner: b.pluginId },
						{ owner: null, id: "kernel-event" },
					],
				});
				const savedViews = (userId: string) =>
					session.run((db) =>
						db.execute<{ id: string; slug: string; plugin_id: null | string }>(
							sql`select id, slug, plugin_id from user_saved_view_effective where user_id = ${userId}`,
							"objects",
						),
					);
				const ownerViews = yield* savedViews(owner);
				const unicodeViews = yield* savedViews(unicodeUser);
				const views = [...ownerViews, ...unicodeViews]
					.filter(({ slug }) => slug === "all-bottles")
					.map(({ id, plugin_id }) => ({ id, pluginId: plugin_id }));
				expect(views).toEqual<unknown>(
					arrayContaining([
						{
							pluginId: a.pluginId,
							id: builtinSavedViewId(owner, definitionOwner(a.pluginId), "all-bottles"),
						},
						{
							pluginId: b.pluginId,
							id: builtinSavedViewId(owner, definitionOwner(b.pluginId), "all-bottles"),
						},
						{
							pluginId: a.pluginId,
							id: builtinSavedViewId(unicodeUser, definitionOwner(a.pluginId), "all-bottles"),
						},
					]),
				);
				expect(new Set(views.map(({ id }) => id)).size).toBe(views.length);
				const kernelView = unicodeViews.find(
					({ id }) => id === builtinSavedViewId(unicodeUser, definitionOwner(null), "collections"),
				);
				expect(kernelView?.id).toBe(
					builtinSavedViewId(unicodeUser, definitionOwner(null), "collections"),
				);
			}),
		testTimeout,
	);
});

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"keeps same-named executable catalogs and requires a provider root from its exact owner",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const a = yield* installRevisionPackage(namespacePackage());
				const b = yield* installRevisionPackage(namespacePackage());
				const broken = namespacePackage();
				const wrongOwner = yield* installRevisionPackage({
					...broken,
					scripts: broken.scripts.filter(({ metadata }) => metadata.kind !== "provider"),
					manifest: {
						...broken.manifest,
						providers: [],
						savedViews: [],
						scripts: broken.manifest.scripts.filter(({ kind }) => kind !== "provider"),
					},
				});
				const provider = table("sandboxProvider", "provider");
				const source = table("importSource", "source");
				const integration = table("integrationProvider", "integration");
				const response = yield* service.executeForUser(
					owner,
					null,
					"kernel",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									sources: rows(source, { fields: [field("owner", column(source, "pluginId"))] }),
									integrations: rows(integration, {
										fields: [field("owner", column(integration, "pluginId"))],
									}),
									providers: rows(provider, {
										fields: [
											field("owner", column(provider, "pluginId")),
											field("packageId", column(provider, "packageId")),
											field("root", column(provider, "rootEntitySchemaSlug")),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const providers = response.data["providers"];
				assert(providers?.type === "rows");
				expect(providers.items).toHaveLength(2);
				expect(
					providers.items
						.map((item) => {
							const pluginOwner = item["owner"];
							assert(typeof pluginOwner === "string");
							return pluginOwner;
						})
						.sort((left, right) => {
							if (left < right) {
								return -1;
							}
							if (left > right) {
								return 1;
							}
							return 0;
						}),
				).toEqual(
					[a.pluginId, b.pluginId].sort((left, right) => {
						if (left < right) {
							return -1;
						}
						if (left > right) {
							return 1;
						}
						return 0;
					}),
				);
				expect(providers.items.every((item) => item["root"] === "bottle")).toBe(true);
				for (const name of ["sources", "integrations"]) {
					const result = response.data[name];
					assert(result?.type === "rows");
					expect(
						result.items
							.flatMap((item) => {
								const pluginOwner = item["owner"];
								if (pluginOwner === null) {
									return [];
								}
								assert(typeof pluginOwner === "string");
								return [pluginOwner];
							})
							.sort((left, right) => {
								if (left < right) {
									return -1;
								}
								if (left > right) {
									return 1;
								}
								return 0;
							}),
					).toEqual(
						[a.pluginId, b.pluginId, wrongOwner.pluginId].sort((left, right) => {
							if (left < right) {
								return -1;
							}
							if (left > right) {
								return 1;
							}
							return 0;
						}),
					);
				}
			}),
		testTimeout,
	);
});

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"binds package references once and rejects a cursor reused with another resolved owner",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const service = yield* RyotQLService;
				const packageA = namespacePackage();
				const packageB = namespacePackage();
				const a = yield* installRevisionPackage(packageA);
				const b = yield* installRevisionPackage(packageB);
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: "a-1", name: "A1", entitySchemaSlug: "bottle", entitySchemaPluginId: a.pluginId },
						{ id: "a-2", name: "A2", entitySchemaSlug: "bottle", entitySchemaPluginId: a.pluginId },
						{ id: "b-1", name: "B1", entitySchemaSlug: "bottle", entitySchemaPluginId: b.pluginId },
					]),
				);
				const entity = table("entity", "entity");
				const query = (packageId: PluginPackageId) => ({
					queries: {
						bottles: rows(entity, {
							limit: 1,
							where: eq(
								column(entity, "entitySchemaPluginId"),
								pluginId({ packageId, kind: "package", scope: "system" }),
							),
							fields: [
								field("id", column(entity, "id")),
								field("owner", pluginId({ packageId, kind: "package", scope: "system" })),
							],
						}),
					},
				});
				const first = (yield* service.executeForUser(
					owner,
					null,
					"plugin",
					{ source: { kind: "inline", document: query(packageA.manifest.metadata.packageId) } },
					"internal",
				)).data["bottles"];
				assert(first?.type === "rows");
				assert(first.pageInfo.nextCursor);
				expect(first.items).toEqual([{ id: "a-1", owner: a.pluginId }]);
				expect(
					(yield* service.executeForUser(
						owner,
						null,
						"plugin",
						{
							pages: { bottles: { after: first.pageInfo.nextCursor } },
							source: { kind: "inline", document: query(packageA.manifest.metadata.packageId) },
						},
						"internal",
					)).data["bottles"],
				).toMatchObject({ items: [{ id: "a-2", owner: a.pluginId }] });
				expect(
					yield* Effect.flip(
						service.executeForUser(
							owner,
							null,
							"plugin",
							{
								pages: { bottles: { after: first.pageInfo.nextCursor } },
								source: { kind: "inline", document: query(packageB.manifest.metadata.packageId) },
							},
							"internal",
						),
					),
				).toMatchObject({ reason: { code: "invalid-cursor" } });
			}),
		testTimeout,
	);
});

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"denies foreign same-slug system reads in roots, includes, subqueries, aggregates, and metadata",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const a = yield* installRevisionPackage(namespacePackage());
				const b = yield* installRevisionPackage(namespacePackage());
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: "a", name: "A", entitySchemaSlug: "bottle", entitySchemaPluginId: a.pluginId },
						{ id: "b", name: "B", entitySchemaSlug: "bottle", entitySchemaPluginId: b.pluginId },
						{
							id: "kernel",
							name: "Kernel",
							entitySchemaSlug: "bottle",
							entitySchemaPluginId: null,
						},
					]),
				);
				yield* session.run((db) =>
					db.insert(tables.event).values([
						{
							id: "a-event",
							entityId: "a",
							userId: owner,
							occurredAt: new Date(0),
							eventSchemaSlug: "changed",
							eventSchemaPluginId: a.pluginId,
						},
						{
							id: "b-event",
							entityId: "b",
							userId: owner,
							occurredAt: new Date(0),
							eventSchemaSlug: "changed",
							eventSchemaPluginId: b.pluginId,
						},
						{
							entityId: "b",
							userId: owner,
							id: "wrong-parent",
							occurredAt: new Date(0),
							eventSchemaSlug: "changed",
							eventSchemaPluginId: a.pluginId,
						},
					]),
				);
				yield* session.run((db) =>
					db.insert(tables.relationship).values([
						{
							id: "a-link",
							sourceEntityId: "a",
							targetEntityId: "a",
							relationshipSchemaSlug: "whiskey-link",
							relationshipSchemaPluginId: a.pluginId,
						},
						{
							id: "b-link",
							sourceEntityId: "b",
							targetEntityId: "b",
							relationshipSchemaSlug: "whiskey-link",
							relationshipSchemaPluginId: b.pluginId,
						},
						{
							sourceEntityId: "a",
							targetEntityId: "b",
							id: "wrong-endpoint",
							relationshipSchemaSlug: "whiskey-link",
							relationshipSchemaPluginId: a.pluginId,
						},
					]),
				);
				const entity = table("entity", "entity");
				const event = table("event", "event");
				const relationship = table("relationship", "relationship");
				const definitions = table("entitySchema", "definition");
				const eventDefinitions = table("eventSchema", "eventDefinition");
				const response = yield* (yield* RyotQLEngine).executeForPlugin(
					{
						entitySchemaSlugs: ["bottle"],
						pluginId: PluginId.make(a.pluginId),
						signalSchemaSlugs: ["whiskey.signal"],
						relationshipSchemaSlugs: ["whiskey-link"],
						packageId: PluginPackageId.make("test/scope"),
						pluginRevisionId: PluginRevisionId.make(a.revisionId),
						eventSchemas: [{ entitySchemaSlug: "bottle", eventSchemaSlug: "changed" }],
					},
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									events: rows(event, { fields: [field("id", column(event, "id"))] }),
									aggregate: aggregate(entity, {
										measures: [measure("count", { function: "count" })],
									}),
									definitions: rows(definitions, {
										fields: [
											field("owner", column(definitions, "pluginId")),
											field("revision", column(definitions, "pluginRevisionId")),
										],
									}),
									eventDefinitions: rows(eventDefinitions, {
										fields: [
											field("owner", column(eventDefinitions, "pluginId")),
											field("entity", column(eventDefinitions, "entitySchemaSlug")),
										],
									}),
									entities: rows(entity, {
										fields: [field("id", column(entity, "id")), field("events", count(event))],
										include: [
											include(relationship, {
												limit: 5,
												key: "links",
												orderBy: [ascending(column(relationship, "id"))],
												fields: [field("id", column(relationship, "id"))],
											}),
										],
									}),
								},
							},
						},
					},
				);
				expect(response.data["entities"]).toMatchObject({
					items: [{ id: "a", events: 1, links: { items: [{ id: "a-link" }] } }],
				});
				expect(response.data["events"]).toMatchObject({ items: [{ id: "a-event" }] });
				expect(response.data["aggregate"]).toEqual({ type: "aggregate", items: [{ count: 1 }] });
				expect(response.data["definitions"]).toMatchObject({
					items: [{ owner: a.pluginId, revision: a.revisionId }],
				});
				expect(response.data["eventDefinitions"]).toMatchObject({
					items: [{ entity: "bottle", owner: a.pluginId }],
				});
			}),
		testTimeout,
	);
});

const packageWithNames = (version: "old" | "current", packageId: PluginPackageId) => {
	const value = namespacePackage(version, packageId);
	return {
		...value,
		manifest: {
			...value.manifest,
			signalSchemas: Array.from(value.manifest.signalSchemas, (signal) => ({
				...signal,
				name: { key: `test.${version}-signal` },
			})),
			relationshipSchemas: Array.from(value.manifest.relationshipSchemas, (relationship) => ({
				...relationship,
				name: { key: `test.${version}-relationship` },
				...(version === "old" ? { userWritePolicy: "source-owner" as const } : {}),
			})),
			entitySchemas: Array.from(value.manifest.entitySchemas, (entity) => ({
				...entity,
				name: { key: `test.${version}-entity` },
				eventSchemas: Array.from(entity.eventSchemas, (event) => ({
					...event,
					name: { key: `test.${version}-event` },
				})),
			})),
		},
	};
};

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"shares complete pinned definition projections across user, plugin and snapshot reads",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const definitions = yield* DefinitionRepository;
				const ownPackage = testPluginPackageId();
				const foreignPackage = testPluginPackageId();
				const own = yield* installRevisionPackage(packageWithNames("old", ownPackage), owner);
				const foreign = yield* installRevisionPackage(
					packageWithNames("old", foreignPackage),
					owner,
				);
				yield* installRevisionPackage(packageWithNames("current", ownPackage), owner);
				const currentForeign = yield* installRevisionPackage(
					packageWithNames("current", foreignPackage),
					owner,
				);
				const context = {
					pluginId: PluginId.make(own.pluginId),
					pluginRevisionId: PluginRevisionId.make(own.revisionId),
				};
				for (const [kind, label] of [
					["entitySchema", "entity"],
					["eventSchema", "event"],
					["relationshipSchema", "relationship"],
					["signalSchema", "signal"],
				] as const) {
					const definition = table(kind, "definition");
					const query = {
						queries: {
							nameOnly: rows(definition, { fields: [field("name", column(definition, "name"))] }),
							complete: rows(definition, {
								fields: [{ tableAlias: "definition", type: "wildcard" as const }],
							}),
						},
					};
					const user = yield* service.executeForUser(
						owner,
						null,
						"plugin",
						{ source: { kind: "inline", document: query } },
						"internal",
						"standard",
						context,
					);
					expect(user.data["nameOnly"]).toEqual<unknown>(
						objectContaining({
							items: arrayContaining([
								{ name: { namespace: own.pluginId, key: `test.old-${label}` } },
								{ name: { namespace: foreign.pluginId, key: `test.current-${label}` } },
							]),
						}),
					);
					const complete = user.data["complete"];
					assert(complete?.type === "rows");
					expect(complete.items).toHaveLength(2);
					expect(user.data["complete"]).toEqual<unknown>(
						objectContaining({
							items: arrayContaining([
								objectContaining({
									pluginId: own.pluginId,
									pluginRevisionId: own.revisionId,
									name: { namespace: own.pluginId, key: `test.old-${label}` },
								}),
								objectContaining({
									pluginId: foreign.pluginId,
									pluginRevisionId: currentForeign.revisionId,
									name: { namespace: foreign.pluginId, key: `test.current-${label}` },
								}),
							]),
						}),
					);
					const plugin = yield* (yield* RyotQLEngine).executeForPlugin(
						{
							...context,
							packageId: ownPackage,
							entitySchemaSlugs: ["bottle"],
							signalSchemaSlugs: ["whiskey.signal"],
							relationshipSchemaSlugs: ["whiskey-link"],
							eventSchemas: [{ entitySchemaSlug: "bottle", eventSchemaSlug: "changed" }],
						},
						{ source: { kind: "inline", document: query } },
					);
					expect(plugin.data["nameOnly"]).toEqual<unknown>(
						objectContaining({
							items: [{ name: { namespace: own.pluginId, key: `test.old-${label}` } }],
						}),
					);
					expect(plugin.data["complete"]).toMatchObject({
						items: [
							{
								pluginId: own.pluginId,
								pluginRevisionId: own.revisionId,
								name: { namespace: own.pluginId, key: `test.old-${label}` },
							},
						],
					});
					if (kind === "relationshipSchema") {
						expect(plugin.data["complete"]).toMatchObject({
							items: [{ userWritePolicy: "source-owner" }],
						});
						expect(user.data["complete"]).toEqual<unknown>(
							objectContaining({
								items: arrayContaining([
									objectContaining({ pluginId: own.pluginId, userWritePolicy: "source-owner" }),
									objectContaining({ userWritePolicy: null, pluginId: foreign.pluginId }),
								]),
							}),
						);
					}
				}
				const snapshot = yield* definitions.getSnapshotForContext(context, owner);
				const entity =
					snapshot.entitySchemas[definitionKey("entity", definitionOwner(own.pluginId), "bottle")];
				expect(entity?.name).toEqual({ key: "test.old-entity" });
				expect(entity?.eventSchemas["changed"]?.name).toEqual({ key: "test.old-event" });
				expect(
					snapshot.relationshipSchemas[
						definitionKey("relationship", definitionOwner(own.pluginId), "whiskey-link")
					],
				).toEqual<unknown>(
					objectContaining({
						userWritePolicy: "source-owner",
						name: { key: "test.old-relationship" },
					}),
				);
				expect(
					snapshot.signalSchemas[
						definitionKey("signal", definitionOwner(own.pluginId), "whiskey.signal")
					]?.name,
				).toEqual({ key: "test.old-signal" });
			}),
		testTimeout,
	);
});

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"keeps private metadata current and reads pinned own metadata without exposing foreign historical revisions",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const definitions = yield* DefinitionRepository;
				const session = yield* DatabaseSession;
				const packageA = namespacePackage();
				const packageB = namespacePackage();
				const a = yield* installRevisionPackage(packageA, owner);
				const b = yield* installRevisionPackage(packageB, owner);
				for (const [value, installed] of [
					[packageA, a],
					[packageB, b],
				] as const) {
					const next = namespacePackage("v2", value.manifest.metadata.packageId);
					yield* persistPluginPackage(
						{
							...next,
							manifest: {
								...next.manifest,
								entitySchemas: Array.from(next.manifest.entitySchemas, (entity) => ({
									...entity,
									name: { key: "test.current-bottle" },
								})),
							},
						},
						{ scope: "user", ownerId: owner, pluginId: installed.pluginId },
					);
				}
				const entitySchema = table("entitySchema", "schema");
				const query = {
					queries: {
						definitions: rows(entitySchema, {
							orderBy: [ascending(column(entitySchema, "pluginId"))],
							fields: [
								field("owner", column(entitySchema, "pluginId")),
								field("name", column(entitySchema, "name")),
								field("revision", column(entitySchema, "pluginRevisionId")),
							],
						}),
					},
				};
				const current = (yield* service.executeForUser(
					owner,
					null,
					"plugin",
					{ source: { kind: "inline", document: query } },
					"internal",
				)).data["definitions"];
				assert(current?.type === "rows");
				expect(current.items).toHaveLength(2);
				expect(current.items).toEqual<unknown>(
					arrayContaining([
						objectContaining({ name: { namespace: a.pluginId, key: "test.current-bottle" } }),
						objectContaining({ name: { namespace: b.pluginId, key: "test.current-bottle" } }),
					]),
				);
				expect(
					current.items.every(
						(item) => item["revision"] !== a.revisionId && item["revision"] !== b.revisionId,
					),
				).toBe(true);
				const context = {
					pluginId: PluginId.make(a.pluginId),
					pluginRevisionId: PluginRevisionId.make(a.revisionId),
				};
				const pinned = (yield* service.executeForUser(
					owner,
					null,
					"plugin",
					{ source: { kind: "inline", document: query } },
					"internal",
					"standard",
					context,
				)).data["definitions"];
				assert(pinned?.type === "rows");
				expect(pinned.items).toEqual<unknown>(
					arrayContaining([
						{
							owner: a.pluginId,
							revision: a.revisionId,
							name: { key: "test.fixture", namespace: a.pluginId },
						},
						{
							owner: b.pluginId,
							revision: anyOf(String),
							name: { namespace: b.pluginId, key: "test.current-bottle" },
						},
					]),
				);
				expect(pinned.items).toHaveLength(2);
				const snapshot = yield* definitions.getSnapshotForContext(context, owner);
				expect(
					snapshot.entitySchemas[definitionKey("entity", definitionOwner(a.pluginId), "bottle")]
						?.name,
				).toEqual({ key: "test.fixture" });
				expect(
					snapshot.entitySchemas[definitionKey("entity", definitionOwner(b.pluginId), "bottle")]
						?.name,
				).toEqual({ key: "test.current-bottle" });
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({
							userId: owner,
							id: "hidden-bottle",
							name: "Hidden bottle",
							entitySchemaSlug: "bottle",
							entitySchemaPluginId: a.pluginId,
						}),
				);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ isHidden: true })
						.where(dbEq(tables.pluginInstallation.id, a.installation.id)),
				);
				const entity = table("entity", "entity");
				const hiddenIdentity = pluginId({
					scope: "user",
					kind: "package",
					packageId: packageA.manifest.metadata.packageId,
				});
				const hidden = yield* service.executeForUser(
					owner,
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									definitions: rows(entitySchema, {
										fields: [field("owner", column(entitySchema, "pluginId"))],
										where: eq(column(entitySchema, "pluginId"), hiddenIdentity),
									}),
									bottles: rows(entity, {
										where: eq(column(entity, "entitySchemaPluginId"), hiddenIdentity),
										fields: [field("id", column(entity, "id")), field("owner", hiddenIdentity)],
									}),
								},
							},
						},
					},
					"internal",
				);
				expect(hidden.data["bottles"]).toMatchObject({
					items: [{ owner: a.pluginId, id: "hidden-bottle" }],
				});
				expect(hidden.data["definitions"]).toMatchObject({ items: [] });
				expect(
					(yield* definitions.getSnapshotForContext(context, owner)).entitySchemas[
						definitionKey("entity", definitionOwner(a.pluginId), "bottle")
					]?.name,
				).toEqual({ key: "test.fixture" });
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ health: "incompatible", healthReason: "Unavailable" })
						.where(dbEq(tables.pluginInstallation.id, a.installation.id)),
				);
				expect(yield* Effect.flip(definitions.getSnapshotForContext(context, owner))).toMatchObject(
					{ context, _tag: "DefinitionReadUnavailable" },
				);
				expect(
					yield* Effect.flip(
						service.executeForUser(
							owner,
							null,
							"plugin",
							{
								source: {
									kind: "inline",
									document: {
										queries: {
											definitions: rows(entitySchema, {
												fields: [
													field("owner", pluginId({ kind: "local", pluginId: context.pluginId })),
												],
											}),
										},
									},
								},
							},
							"internal",
						),
					),
				).toMatchObject({ reason: { issue: "unavailable", code: "unresolved-query-owner" } });
			}),
		testTimeout,
	);
});
