import { expect } from "bun:test";

import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { PgDialect } from "drizzle-orm/pg-core";
import { Context, Effect, Layer, Ref, Result } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { fakeDatabaseSession } from "#testing/effect";

import { CollectionsRepository } from "./repository";

type CollectionQuery = { readonly sql: string; readonly columns: ReadonlyArray<string> };

const pluginCollectionRow = {
	properties: {},
	externalId: null,
	providerId: null,
	name: "Favorites",
	createdAt: new Date(0),
	updatedAt: new Date(0),
	id: "plugin-collection",
	entitySchemaSlug: "collection",
	entitySchemaPluginId: "collection-plugin",
};

class CollectionQueries extends Context.Service<
	CollectionQueries,
	{ readonly entries: Effect.Effect<ReadonlyArray<CollectionQuery>> }
>()("@ryot-io/kernel-backend/modules/collections/repository.integration.test/CollectionQueries") {}

const collectionQueriesLayer = Layer.unwrap(
	Effect.gen(function* () {
		const entries = yield* Ref.make<ReadonlyArray<CollectionQuery>>([]);
		const dialect = new PgDialect();
		type Statement = Parameters<typeof dialect.sqlToQuery>[0];
		const memberEntityRow = {
			userId: "user",
			id: "foreign-entity",
			entitySchemaSlug: "record",
			entitySchemaPluginId: "foreign-plugin",
		};
		const database = {
			select: (selection: Record<string, unknown>) => ({
				from: () => ({
					where: (condition: { getSQL: () => Statement }) => {
						const query = () => {
							const { sql } = dialect.sqlToQuery(condition.getSQL());
							const columns = Object.keys(selection);
							let rows: ReadonlyArray<typeof memberEntityRow | typeof pluginCollectionRow> = [
								memberEntityRow,
							];
							if (columns.includes("providerId")) {
								if (sql.includes("entity_schema_plugin_id") && sql.includes("is null")) {
									rows = [];
								} else {
									rows = [pluginCollectionRow];
								}
							}
							return Ref.update(entries, (all) => [...all, { sql, columns }]).pipe(
								Effect.andThen(Effect.succeed(rows)),
							);
						};
						return Object.assign(query(), { limit: query });
					},
				}),
			}),
		};
		const repository = CollectionsRepository.layer.pipe(
			Layer.provideMerge(Layer.mock(DefinitionRepository)({})),
			Layer.provideMerge(fakeDatabaseSession(database)),
		);
		return Layer.merge(repository, Layer.succeed(CollectionQueries, { entries: Ref.get(entries) }));
	}),
);

layer(collectionQueriesLayer)((test) => {
	test.effect(
		"filters plugin collections and preserves membership entity owners",
		() =>
			Effect.gen(function* () {
				const repository = yield* CollectionsRepository;
				const userId = UserId.make("user");
				expect(
					yield* repository.findCollectionsByNameForUser({ userId, names: ["Favorites"] }),
				).toEqual([]);
				expect(
					yield* repository.getCollectionById(EntityId.make("plugin-collection"), userId),
				).toBeNull();
				expect(
					yield* repository.getEntityForMembership(EntityId.make("foreign-entity"), userId),
				).toEqual({
					userId,
					entitySchemaSlug: "record",
					id: EntityId.make("foreign-entity"),
					entitySchemaPluginId: "foreign-plugin",
				});
				const [byName, byId, membership] = yield* (yield* CollectionQueries).entries;
				expect(byName?.sql).toContain('"entity"."entity_schema_slug" = $');
				expect(byName?.sql).toContain('"entity"."entity_schema_plugin_id" is null');
				expect(byName?.sql).not.toContain("external_id");
				expect(byName?.sql).not.toContain("provider_id");
				expect(byId?.sql).toContain("entity_schema_plugin_id");
				expect(byId?.sql).toContain("is null");
				expect(membership?.columns).toContain("entitySchemaPluginId");
			}),
		testTimeout,
	);
});

const insertCollectionRows = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.plugin)
				.values({ status: "inactive", id: "collection-plugin", packageId: testPluginPackageId() });
			yield* db.insert(tables.entity).values([
				{ id: "shelf", name: "Shelf", userId: "owner", entitySchemaSlug: "collection" },
				{ id: "empty", name: "Empty", userId: "owner", entitySchemaSlug: "collection" },
				{ name: "A", id: "member-a", userId: "owner", entitySchemaSlug: "record" },
				{ name: "B", id: "member-b", userId: "owner", entitySchemaSlug: "record" },
				{ name: "C", id: "member-c", userId: "owner", entitySchemaSlug: "record" },
			]);
			const membership = {
				userId: "owner",
				targetEntityId: "shelf",
				relationshipSchemaSlug: "member-of",
			};
			yield* db.insert(tables.relationship).values([
				{ ...membership, id: "a", properties: { rank: -2 }, sourceEntityId: "member-a" },
				{ ...membership, id: "b", properties: { rank: -99 }, sourceEntityId: "member-b" },
				{
					...membership,
					id: "c",
					sourceEntityId: "member-c",
					properties: { rank: 0, note: "unranked" },
				},
			]);
		}),
	);
});

layer(CollectionsRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"checks collection order revision ownership and reads memberships",
		() =>
			Effect.gen(function* () {
				yield* insertCollectionRows;
				const repository = yield* CollectionsRepository;
				const userId = UserId.make("owner");
				const shelf = EntityId.make("shelf");
				expect(yield* repository.getOrderRevision(shelf, userId)).toBe(1);
				expect(yield* repository.getOrderRevision(EntityId.make("empty"), userId)).toBe(0);
				expect(yield* repository.getOrderRevision(shelf, UserId.make("recipient"))).toBeNull();
				expect(
					yield* repository.findMembership({
						userId,
						collectionId: shelf,
						entityId: EntityId.make("member-c"),
					}),
				).toEqual<unknown>({ id: "c", properties: { rank: 0, note: "unranked" } });
				expect(
					(yield* repository.findCollectionsByNameForUser({ userId, names: ["Shelf"] }))[0],
				).toMatchObject({ id: shelf });
			}),
		testTimeout,
	);

	test.effect(
		"enforces unique kernel collection names per user only",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const insert = (row: { id: string } & Partial<typeof tables.entity.$inferInsert>) =>
					Effect.result(
						session.transaction(
							session.run((db) =>
								db
									.insert(tables.entity)
									.values({
										name: "Shelf",
										userId: "owner",
										entitySchemaSlug: "collection",
										...row,
									}),
							),
						),
					);
				const duplicate = yield* insert({ id: "duplicate" });
				expect(Result.isFailure(duplicate) && duplicate.failure).toMatchObject({
					code: "23505",
					constraint: "entity_collection_name_unique",
				});
				for (const row of [
					{ id: "other-user", userId: "recipient" },
					{ id: "record", entitySchemaSlug: "record" },
					{ id: "plugin", entitySchemaPluginId: "collection-plugin" },
				]) {
					expect(Result.isSuccess(yield* insert(row))).toBe(true);
				}
			}),
		testTimeout,
	);
});
