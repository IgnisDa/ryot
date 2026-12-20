import { expect } from "bun:test";

import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { prepareSavedViewDocument } from "@ryot-io/definitions/saved-view-queries";
import {
	and,
	ascending,
	column,
	isNotNull,
	isNull,
	jsonElementsJoin,
	literal,
	or,
	table,
} from "@ryot-io/ryotql";
import {
	collectionArguments,
	collectionMembersAggregateRecipe,
	collectionMembersCountRecipe,
	collectionMembersRecipe,
} from "@ryot-io/ryotql-recipes/collections";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";

import { insertPluginRevision } from "#modules/plugins/test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const selection: RyotQLDocument = {
	parameters: {
		fields: {
			prefix: { type: "string", label: "Prefix", defaultValue: "A", description: "Name prefix" },
		},
	},
	queries: {
		items: {
			from: { alias: "item", table: "entity" },
			output: {
				type: "rows",
				pagination: { limit: 1 },
				fields: [{ key: "id", expr: { field: "id", type: "column", tableAlias: "item" } }],
				orderBy: [{ direction: "asc", expr: { field: "id", type: "column", tableAlias: "item" } }],
			},
			where: {
				type: "and",
				predicates: [
					{
						type: "startsWith",
						right: { name: "prefix", type: "parameter" },
						left: { field: "name", type: "column", tableAlias: "item" },
					},
					{
						operator: "gte",
						type: "comparison",
						left: { type: "column", tableAlias: "item", field: "createdAt" },
						right: { amount: -100, unit: "year", type: "dateAdd", expr: { type: "now" } },
					},
				],
			},
		},
	},
};
const entities: RyotQLDocument = {
	parameters: {
		fields: {
			source: {
				type: "string",
				label: "Source",
				validation: { required: true },
				description: "Stored selection",
				reference: { kind: "entity-source" },
			},
		},
	},
	queries: {
		items: {
			from: { alias: "selection", parameter: "source", type: "sourceEntity" },
			output: {
				type: "rows",
				pagination: { limit: 1 },
				fields: [
					{ key: "id", expr: { type: "column", field: "entityId", tableAlias: "selection" } },
				],
				orderBy: [
					{ direction: "asc", expr: { field: "rank", type: "column", tableAlias: "selection" } },
				],
			},
		},
	},
};
const settings = {
	pageSize: 10,
	layouts: ["grid"],
	tableColumns: null,
	sourceName: "items",
	defaultLayout: "grid",
	summary: { image: null, subtitle: null },
	subject: { entityAlias: "item", schemas: [{ slug: "root", owner: { kind: "kernel" } }] },
} as const;
const renderer = { kind: "kernel", name: "entity-browser" } as const;

const savedSelection = () => {
	const items = selection.queries["items"];
	assert(items?.output.type === "rows");
	const controlled = {
		...items,
		where: and(...(items.where ? [items.where] : []), { type: "filter" }),
		output: {
			...items.output,
			orderBy: [ascending(column(table("entity", "item"), "entitySchemaSlug"))],
		},
	};
	return Result.getOrThrow(
		prepareSavedViewDocument(renderer, settings, {
			...selection,
			controls: {
				filter: {
					kind: "outputs",
					fields: [{ key: "id", field: "id", label: "ID", type: "text", kind: "value" }],
				},
			},
			queries: {
				items: controlled,
				librarySearch: {
					...controlled,
					joins: [jsonElementsJoin("inner", "matches", literal(["one", "two"]))],
				},
			},
		}),
	);
};
const savedReference = {
	slug: "saved",
	kind: "plugin",
	pluginId: PluginId.make("owned-views"),
} as const;
const collection = encodeEntitySourceReference({
	kind: "collection",
	collectionId: EntityId.make("shelf"),
});
const savedSource = encodeEntitySourceReference({ kind: "saved-view", reference: savedReference });

const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db.insert(tables.user).values([
				{ id: "owner", name: "Owner", email: "owner@test.local" },
				{ id: "other", name: "Other", email: "other@test.local" },
			]);
			yield* db.insert(tables.plugin).values([
				{
					id: "owned",
					ownerId: "owner",
					status: "inactive",
					packageId: PluginPackageId.make("test/owned"),
				},
				{
					id: "foreign",
					ownerId: "other",
					status: "inactive",
					packageId: PluginPackageId.make("test/foreign"),
				},
				{
					ownerId: "owner",
					id: "owned-views",
					status: "disabled",
					packageId: PluginPackageId.make("test/owned-views"),
				},
			]);
			yield* insertPluginRevision(db, {
				pluginId: "owned-views",
				id: "owned-views-revision",
				contentHash: "owned-views-hash",
				manifest: {
					...fixtureManifest(),
					metadata: {
						...fixtureManifest().metadata,
						packageId: PluginPackageId.make("test/owned-views"),
					},
				},
			});
			yield* db
				.update(tables.plugin)
				.set({ status: "active", activeRevisionId: "owned-views-revision" })
				.where(eq(tables.plugin.id, "owned-views"));
			yield* db
				.insert(tables.pluginInstallation)
				.values({ userId: "owner", pluginId: "owned-views", id: "owned-views-installation" });
			yield* db.insert(tables.entity).values([
				{
					id: "o",
					name: "Owned",
					userId: "owner",
					entitySchemaSlug: "item",
					entitySchemaPluginId: "owned",
				},
				{
					id: "f",
					name: "Foreign",
					userId: "owner",
					entitySchemaSlug: "item",
					entitySchemaPluginId: "foreign",
				},
				{ id: "a", name: "Alpha", userId: "owner", entitySchemaSlug: "root" },
				{ id: "b", name: "Another", userId: "owner", entitySchemaSlug: "root" },
				{ id: "c", name: "Beta", userId: "owner", entitySchemaSlug: "root" },
				{ id: "shelf", name: "Shelf", userId: "owner", entitySchemaSlug: "collection" },
			]);
			yield* db
				.insert(tables.relationship)
				.values([
					{
						userId: "owner",
						id: "membership-a",
						sourceEntityId: "a",
						targetEntityId: "shelf",
						properties: { rank: 1 },
						relationshipSchemaSlug: "member-of",
					},
					{
						userId: "owner",
						id: "membership-b",
						sourceEntityId: "b",
						targetEntityId: "shelf",
						properties: { rank: 2 },
						relationshipSchemaSlug: "member-of",
					},
					...["o", "f"].map((sourceEntityId, index) => ({
						sourceEntityId,
						userId: "owner",
						targetEntityId: "shelf",
						properties: { rank: index + 5 },
						id: `membership-${sourceEntityId}`,
						relationshipSchemaSlug: "member-of",
					})),
				]);
			yield* db
				.insert(tables.definitionSavedView)
				.values({
					settings,
					icon: "box",
					position: 0,
					sortOrder: 0,
					slug: "saved",
					arguments: { prefix: "A" },
					dataSources: savedSelection(),
					pluginRevisionId: "owned-views-revision",
					renderer: { kind: "kernel", name: "entity-browser" },
					name: { key: "test.saved", namespace: "owned-views" },
				});
			yield* db
				.insert(tables.definitionEntitySchema)
				.values({
					icon: "box",
					position: 0,
					slug: "unsafe",
					mergeIdentityProperties: [],
					propertiesSchema: { fields: {} },
					name: { key: "test.unsafe", namespace: "kernel" },
					browse: {
						fields: [
							{
								key: "owner",
								type: "text",
								kind: "value",
								label: { key: "test.owner", namespace: "kernel" },
								expression: { type: "column", field: "ownership", tableAlias: "subject" },
							},
						],
					},
				});
		}),
	);
});
const database = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(
	Layer.provideMerge(isolatedDatabaseLayer("ryotql_execution_reference")),
	Layer.provide(makeAppConfigLayer()),
);

layer(database)((test) => {
	test.effect("projects filtered keys, rows, and distinct counts from saved selections", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			const source = { query: "items", kind: "savedView", reference: savedReference } as const;
			const run = (request: ExecutionRequest) =>
				service.executeForUser("owner", null, "plugin", request, "internal");
			const first = (yield* run({ source })).data["items"];
			assert(first?.type === "rows" && first.pageInfo.hasMore);
			expect(first.items.map((row) => row["id"])).toEqual(["a"]);
			const keys: ExecutionRequest = {
				pages: { items: { limit: 1 } },
				source: { ...source, result: "ids" },
			};
			const firstKeys = (yield* run(keys)).data["items"];
			assert(firstKeys?.type === "rows" && firstKeys.pageInfo.nextCursor);
			expect(firstKeys.items).toEqual([{ id: "a" }]);
			expect(
				(yield* run({ ...keys, pages: { items: { after: firstKeys.pageInfo.nextCursor } } })).data[
					"items"
				]?.items,
			).toEqual([{ id: "b" }]);
			const count = { ...source, result: "count" } as const;
			expect(
				(yield* run({ source: count, filter: { value: "b", field: "id", operator: "is" } })).data[
					"items"
				]?.items,
			).toEqual([{ count: 1 }]);
			expect(
				(yield* run({ source: count, filter: { field: "id", operator: "is", value: "missing" } }))
					.data["items"]?.items,
			).toEqual([{ count: 0 }]);
			expect(
				(yield* run({ source: { ...count, query: "librarySearch" } })).data["librarySearch"]?.items,
			).toEqual([{ count: 2 }]);
		}),
	);

	test.effect(
		"defaults arguments, binds date arithmetic and fences cursors without fencing the moving clock",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const first = yield* service.executeForUser(
					"owner",
					null,
					"plugin",
					{ source: { kind: "inline", document: selection } },
					"internal",
				);
				const page = first.data["items"];
				assert(page?.type === "rows" && page.pageInfo.nextCursor);
				expect(page.items).toEqual([{ id: "a" }]);
				yield* TestClock.adjust("1 day");
				const request = {
					source: { kind: "inline", document: selection },
					pages: { items: { after: page.pageInfo.nextCursor } },
				} as const;
				const second = yield* service.executeForUser("owner", null, "plugin", request, "internal");
				expect(second.data["items"]?.items).toEqual([{ id: "b" }]);
				assertExitFails(
					yield* Effect.exit(
						service.executeForUser(
							"owner",
							null,
							"plugin",
							{ ...request, arguments: { prefix: "B" } },
							"internal",
						),
					),
					new RyotQLBadRequest({ reason: { code: "invalid-cursor" } }),
				);
				assertExitFails(
					yield* Effect.exit(
						service.executeForUser(
							"owner",
							null,
							"plugin",
							{ source: request.source, arguments: { unexpected: true } },
							"internal",
						),
					),
					new RyotQLBadRequest({
						reason: {
							code: "invalid-query",
							message: "Invalid arguments: unexpected: Expected no excess property",
						},
					}),
				);
			}),
	);

	test.effect(
		"loads saved selections with their saved arguments and refuses another owner's reference",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const request = {
					arguments: { source: savedSource },
					source: { kind: "inline", document: entities },
				} as const;
				const result = yield* service.executeForUser("owner", null, "plugin", request, "internal");
				expect(result.data["items"]?.items).toEqual([{ id: "a" }]);
				assertExitFails(
					yield* Effect.exit(service.executeForUser("other", null, "plugin", request, "internal")),
					new RyotQLBadRequest({
						reason: { code: "invalid-query", message: `Source '${savedSource}' is unavailable` },
					}),
				);
			}),
	);

	test.effect("fences collection cursors after a server-observed reorder", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			const request = {
				arguments: { source: collection },
				source: { kind: "inline", document: entities },
			} as const;
			const first = (yield* service.executeForUser("owner", null, "plugin", request, "internal"))
				.data["items"];
			assert(first?.type === "rows" && first.pageInfo.nextCursor);
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.update(tables.relationship)
					.set({ properties: { rank: 3 } })
					.where(eq(tables.relationship.id, "membership-a")),
			);
			const stale = (yield* service.executeForUser(
				"owner",
				null,
				"plugin",
				{ ...request, pages: { items: { after: first.pageInfo.nextCursor } } },
				"internal",
			)).data["items"];
			expect(stale).toMatchObject({
				items: [],
				type: "rows",
				pageInfo: { stale: true, hasMore: false, nextCursor: null },
			});
			assert(stale?.type === "rows");
			expect(Object.values(stale.pageInfo.sourceRevisions ?? {})).toEqual(
				Object.values(first.pageInfo.sourceRevisions ?? {}).map((revision) => revision + 1),
			);
			for (const after of [
				first.pageInfo.nextCursor + "tampered",
				first.pageInfo.nextCursor.split(".")[0] ?? "",
			]) {
				assertExitFails(
					yield* Effect.exit(
						service.executeForUser(
							"owner",
							null,
							"plugin",
							{ ...request, pages: { items: { after } } },
							"internal",
						),
					),
					new RyotQLBadRequest({ reason: { code: "invalid-cursor" } }),
				);
			}
			assertExitFails(
				yield* Effect.exit(
					service.executeForUser(
						"owner",
						null,
						"plugin",
						{
							...request,
							arguments: { source: savedSource },
							pages: { items: { after: first.pageInfo.nextCursor } },
						},
						"internal",
					),
				),
				new RyotQLBadRequest({ reason: { code: "invalid-cursor" } }),
			);
		}),
	);

	test.effect("decodes an empty stale collection page with its current order revision", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			const recipe = collectionMembersRecipe();
			const request = {
				arguments: collectionArguments("shelf"),
				source: { kind: "inline", query: recipe.query, document: recipe.document },
			} as const;
			const firstResponse = yield* service.executeForUser(
				"owner",
				null,
				"kernel",
				{ ...request, pages: { members: { limit: 1 } } },
				"internal",
			);
			const first = yield* Effect.fromResult(recipe.decode(firstResponse)).pipe(Effect.orDie);
			assert(first.pageInfo.nextCursor);
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.update(tables.relationship)
					.set({ properties: { rank: 4 } })
					.where(eq(tables.relationship.id, "membership-a")),
			);
			const staleResponse = yield* service.executeForUser(
				"owner",
				null,
				"kernel",
				{ ...request, pages: { members: { limit: 1, after: first.pageInfo.nextCursor } } },
				"internal",
			);
			const stale = yield* Effect.fromResult(recipe.decode(staleResponse)).pipe(Effect.orDie);
			expect(stale).toMatchObject({
				items: [],
				stale: true,
				orderRevision: first.orderRevision + 1,
			});
		}),
	);

	test.effect(
		"counts and pages a collection with more members than fit in one statement parameter",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.entity)
							.values({
								id: "bulk",
								name: "Bulk",
								userId: "owner",
								entitySchemaSlug: "collection",
							});
						yield* db.execute(
							sql`insert into entity (id, name, user_id, entity_schema_slug)
						select 'bulk-' || g, 'Member ' || g, 'owner', 'bulk-member' from generate_series(1, 10001) g`,
						);
						yield* db.execute(
							sql`insert into relationship (id, user_id, source_entity_id, target_entity_id, relationship_schema_slug, properties)
						select 'bulk-membership-' || g, 'owner', 'bulk-' || g, 'bulk', 'member-of', jsonb_build_object('rank', g)
						from generate_series(1, 10001) g`,
						);
					}),
				);
				const service = yield* RyotQLService;
				const count = collectionMembersCountRecipe();
				const total = yield* service
					.executeForUser(
						"owner",
						null,
						"kernel",
						{
							arguments: collectionArguments("bulk"),
							source: { kind: "inline", query: count.query, document: count.document },
						},
						"internal",
					)
					.pipe(
						Effect.flatMap((response) => Effect.orDie(Effect.fromResult(count.decode(response)))),
					);
				expect(total).toBe(10_001);
				const members = collectionMembersRecipe();
				const page = (after?: string) =>
					service
						.executeForUser(
							"owner",
							null,
							"kernel",
							{
								arguments: collectionArguments("bulk"),
								pages: { members: { limit: 2, ...(after === undefined ? {} : { after }) } },
								source: { kind: "inline", query: members.query, document: members.document },
							},
							"internal",
						)
						.pipe(
							Effect.flatMap((response) =>
								Effect.orDie(Effect.fromResult(members.decode(response))),
							),
						);
				const first = yield* page();
				expect(first.items.map(({ entityId }) => entityId)).toEqual(
					[1, 2].map((index) => EntityId.make(`bulk-${index}`)),
				);
				assert(first.pageInfo.nextCursor);
				const second = yield* page(first.pageInfo.nextCursor);
				expect(second.items.map(({ entityId }) => entityId)).toEqual(
					[3, 4].map((index) => EntityId.make(`bulk-${index}`)),
				);
			}),
	);

	test.effect(
		"groups collection members by type with their owner packages, as when every member joins its owner",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const recipe = collectionMembersAggregateRecipe;
				const owner = column(table("plugin", "collectionMemberOwnerPlugin"), "id");
				const aggregateQuery = recipe.document.queries["aggregate"];
				assert(aggregateQuery);
				const run = (document: RyotQLDocument) =>
					service
						.executeForUser(
							"owner",
							null,
							"kernel",
							{ source: { document, kind: "inline" }, arguments: collectionArguments("shelf") },
							"internal",
						)
						.pipe(
							Effect.flatMap((response) =>
								Effect.orDie(Effect.fromResult(recipe.decode(response))),
							),
						);
				const grouped = yield* run(recipe.document);
				expect(grouped).toEqual(
					yield* run({
						...recipe.document,
						queries: {
							aggregate: { ...aggregateQuery, where: or(isNull(owner), isNotNull(owner)) },
						},
					}),
				);
				expect(
					grouped.items.map(({ count, ownerPluginId, ownerPackageId, entitySchemaSlug }) => ({
						count,
						ownerPluginId,
						ownerPackageId,
						entitySchemaSlug,
					})),
				).toEqual([
					{ count: 1, ownerPackageId: null, entitySchemaSlug: "item", ownerPluginId: "foreign" },
					{
						count: 1,
						ownerPluginId: "owned",
						entitySchemaSlug: "item",
						ownerPackageId: "test/owned",
					},
					{ count: 2, ownerPluginId: null, ownerPackageId: null, entitySchemaSlug: "root" },
				]);
			}),
	);

	test.effect("rejects source cycles before executing a materialized selection", () =>
		Effect.gen(function* () {
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(tables.definitionSavedView)
					.values({
						icon: "box",
						position: 1,
						sortOrder: 1,
						slug: "cycle",
						dataSources: entities,
						name: { key: "test.cycle", namespace: "kernel" },
						renderer: { kind: "kernel", name: "entity-browser" },
						settings: { ...settings, subject: { ...settings.subject, entityAlias: "selection" } },
						arguments: {
							source: encodeEntitySourceReference({
								kind: "saved-view",
								reference: { slug: "cycle", kind: "kernel" },
							}),
						},
					}),
			);
			const service = yield* RyotQLService;
			assertExitFails(
				yield* Effect.exit(
					service.executeForUser(
						"owner",
						null,
						"plugin",
						{
							source: {
								query: "items",
								kind: "savedView",
								reference: { slug: "cycle", kind: "kernel" },
							},
						},
						"internal",
					),
				),
				new RyotQLBadRequest({
					reason: { code: "invalid-query", message: "Query sources must not reference themselves" },
				}),
			);
		}),
	);
});
