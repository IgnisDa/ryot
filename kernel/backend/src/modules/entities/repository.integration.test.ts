import { expect } from "bun:test";

import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	EntityId,
	EntitySchemaSlug,
	SandboxProviderId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { buildDefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, inArray } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Context, DateTime, Effect, Layer, Ref } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import * as tables from "#schema/tables/combined";
import { fakeDatabaseSession } from "#testing/effect";
import type { MockOverrides } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { EntitiesRepository } from "./repository";

const mockPluginRuntime = Layer.mock(PluginRuntimeResolver);

const makePluginRuntime = (overrides: MockOverrides<typeof mockPluginRuntime> = {}) =>
	mockPluginRuntime({ ...overrides });

const tool = (id: string, name: string, kind: string, userId: null | UserId) => ({
	id,
	name,
	userId,
	properties: { kind },
	entitySchemaSlug: "tool",
});

const repositoryWithDatabase = (db: object, pluginRuntime = makePluginRuntime()) => {
	const database = db;
	return Layer.merge(
		EntitiesRepository.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					Layer.mock(DefinitionRepository)({}),
					pluginRuntime,
					fakeDatabaseSession(database),
				),
			),
		),
		fakeDatabaseSession(database),
	);
};

type Recorder = (entry: unknown) => Effect.Effect<void>;

class RecordedQueries extends Context.Service<
	RecordedQueries,
	{ readonly entries: Effect.Effect<ReadonlyArray<unknown>> }
>()("@ryot-io/kernel-backend/modules/entities/repository.integration.test/RecordedQueries") {}

const recordingLayer = <A>(
	provide: (db: object) => Layer.Layer<A>,
	makeDb: (record: Recorder) => object,
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const entries = yield* Ref.make<ReadonlyArray<unknown>>([]);
			const db = makeDb((entry) => Ref.update(entries, (all) => [...all, entry]));
			return Layer.merge(
				provide(db),
				Layer.succeed(RecordedQueries, { entries: Ref.get(entries) }),
			);
		}),
	);

const recordedEntries = Effect.flatMap(RecordedQueries, (recorded) => recorded.entries);

const dialect = new PgDialect();
type Statement = Parameters<typeof dialect.sqlToQuery>[0];

layer(
	recordingLayer(repositoryWithDatabase, (record) => ({
		execute: (statement: Statement) => record(dialect.sqlToQuery(statement).params),
	})),
)((test) => {
	test.effect(
		"locks provider entity identities in canonical order",
		() =>
			Effect.gen(function* () {
				const repository = yield* EntitiesRepository;
				const common = {
					scope: "global" as const,
					entitySchemaPluginId: "plugin-1",
					providerId: SandboxProviderId.make("provider-1"),
					entitySchemaSlug: EntitySchemaSlug.make("person"),
				};
				const inputs = [
					{ ...common, externalId: "zeta" },
					{ ...common, externalId: "alpha" },
					{ ...common, externalId: "Alpha" },
					{ ...common, externalId: "zeta" },
				];
				yield* repository.lockProviderEntityMutations(inputs);
				yield* repository.lockProviderEntityMutations(inputs.toReversed());

				expect(yield* recordedEntries).toEqual([
					[
						'["provider-entity","global","global","plugin-1","person","provider-1","Alpha"]',
						'["provider-entity","global","global","plugin-1","person","provider-1","alpha"]',
						'["provider-entity","global","global","plugin-1","person","provider-1","zeta"]',
					],
					[
						'["provider-entity","global","global","plugin-1","person","provider-1","Alpha"]',
						'["provider-entity","global","global","plugin-1","person","provider-1","alpha"]',
						'["provider-entity","global","global","plugin-1","person","provider-1","zeta"]',
					],
				]);
			}),
		testTimeout,
	);
});

const lockRecordingLayer = () =>
	recordingLayer(repositoryWithDatabase, (record) => ({
		select: () => ({
			from: () => {
				let predicateParams: unknown[] = [];
				let ordered = false;
				const query = {
					orderBy: (_column: unknown) => {
						ordered = true;
						return query;
					},
					for: (strength: string) =>
						record({ ordered, strength, predicateParams }).pipe(Effect.as([])),
					where: (condition: { getSQL: () => Statement }) => {
						predicateParams = dialect.sqlToQuery(condition.getSQL()).params;
						return query;
					},
				};
				return query;
			},
		}),
	}));

layer(lockRecordingLayer())((test) => {
	test.effect(
		"locks references beyond the bind limit in globally sorted chunks",
		() =>
			Effect.gen(function* () {
				const repository = yield* EntitiesRepository;
				const ids = Array.from({ length: 32_768 }, (_, index) =>
					EntityId.make(`entity-${String(index).padStart(5, "0")}`),
				);
				yield* repository.lockEntityReferencesByIds(ids.toReversed());

				const entries = yield* recordedEntries;
				expect(entries.length).toBeGreaterThan(1);
				expect(
					entries.flatMap((entry) => {
						expect(entry).toMatchObject({ ordered: true, strength: "key share" });
						assert(typeof entry === "object" && entry !== null && "predicateParams" in entry);
						return entry.predicateParams;
					}),
				).toEqual(ids);
			}),
		testTimeout,
	);
});

const entityRepositoriesLayer = EntitiesRepository.layer.pipe(
	Layer.provide(Layer.mergeAll(Layer.mock(DefinitionRepository)({}), makePluginRuntime())),
	Layer.provideMerge(isolatedDatabaseLayer("entities_repository_writes")),
);

layer(entityRepositoriesLayer)((test) => {
	test.effect(
		"restores entities with their given identities, timestamps, and payloads",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const createdAt = DateTime.toDateUtc(DateTime.makeUnsafe("2024-01-01T00:00:00.000Z"));
				const updatedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2025-01-01T00:00:00.000Z"));
				yield* repository.insertMany([
					{
						createdAt,
						updatedAt,
						scope: "global",
						populatedAt: null,
						entitySchemaPluginId: null,
						id: EntityId.make("archived-id"),
						name: "Archived 'quoted' {name} \\ NULL",
						entitySchemaSlug: EntitySchemaSlug.make("record"),
						properties: { exact: true, nested: [null, "a,b"], text: 'with "quotes"' },
					},
					{
						createdAt,
						updatedAt,
						name: "Second",
						properties: {},
						scope: "global",
						externalId: "external-1",
						entitySchemaPluginId: null,
						id: EntityId.make("second-id"),
						entitySchemaSlug: EntitySchemaSlug.make("record"),
						populatedAt: DateTime.toDateUtc(DateTime.makeUnsafe("2025-06-01T00:00:00.000Z")),
					},
				]);
				expect(
					yield* repository.insertMany([
						{
							properties: {},
							scope: "global",
							name: "Duplicate",
							populatedAt: null,
							entitySchemaPluginId: null,
							id: EntityId.make("archived-id"),
							entitySchemaSlug: EntitySchemaSlug.make("record"),
						},
					]),
				).toEqual([]);
				const [archived, second] = yield* session.run((db) =>
					db
						.select({
							id: tables.entity.id,
							name: tables.entity.name,
							createdAt: tables.entity.createdAt,
							updatedAt: tables.entity.updatedAt,
							properties: tables.entity.properties,
							populatedAt: tables.entity.populatedAt,
						})
						.from(tables.entity)
						.where(inArray(tables.entity.id, ["archived-id", "second-id"]))
						.orderBy(tables.entity.id),
				);
				expect(archived).toEqual({
					createdAt,
					updatedAt,
					populatedAt: null,
					id: "archived-id",
					name: "Archived 'quoted' {name} \\ NULL",
					properties: { exact: true, nested: [null, "a,b"], text: 'with "quotes"' },
				});
				expect(second?.id).toBe("second-id");
			}),
		testTimeout,
	);
	test.effect(
		"increments content generation only for canonical name or property changes",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const entityId = EntityId.make("content-generation-entity");
				yield* repository.insertMany([
					{
						id: entityId,
						scope: "global",
						name: "Original",
						populatedAt: null,
						properties: { a: 1, b: 2 },
						entitySchemaPluginId: null,
						entitySchemaSlug: EntitySchemaSlug.make("record"),
					},
				]);
				const generation = session
					.run((db) =>
						db
							.select({ value: tables.entity.contentGeneration })
							.from(tables.entity)
							.where(eq(tables.entity.id, entityId)),
					)
					.pipe(Effect.map(([row]) => row?.value));
				const update = (
					name: string,
					properties: Record<string, unknown>,
					populatedAt: Date | null = null,
				) =>
					session.transaction(
						repository.updateEntity(new WriteTransaction(), {
							name,
							entityId,
							properties,
							populatedAt,
						}),
					);
				expect(yield* generation).toBe(1);
				yield* update("Renamed", { a: 1, b: 2 });
				expect(yield* generation).toBe(2);
				yield* update("Renamed", { a: 1, b: 3 });
				expect(yield* generation).toBe(3);
				yield* update("Renamed", { b: 3, a: 1 });
				expect(yield* generation).toBe(3);
				const populatedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"));
				yield* update("Renamed", { a: 1, b: 3 }, populatedAt);
				yield* session.transaction(repository.stampRelatedPopulated(entityId, populatedAt));
				expect(yield* generation).toBe(3);
			}),
		testTimeout,
	);
});

const portableRow = {
	name: "Entity",
	properties: {},
	id: "entity-id",
	externalId: null,
	populatedAt: null,
	providerSlug: null,
	providerPluginId: null,
	entitySchemaSlug: "entity",
	entitySchemaPluginId: null,
	createdAt: new Date("2024-01-01T00:00:00.000Z"),
	updatedAt: new Date("2025-01-01T00:00:00.000Z"),
};
const portableQuery = {
	where: () => portableQuery,
	leftJoin: () => portableQuery,
	orderBy: () => Effect.succeed([portableRow]),
};

layer(
	EntitiesRepository.layer.pipe(
		Layer.provide(Layer.mergeAll(Layer.mock(DefinitionRepository)({}), makePluginRuntime())),
		Layer.provideMerge(isolatedDatabaseLayer("entities_repository_user_batch_reads")),
	),
)((test) => {
	test.effect(
		"reads only entities visible to the user in a batch",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const owner = UserId.make("batch-owner");
				const other = UserId.make("batch-other");
				yield* session.run((db) =>
					db.insert(tables.user).values([
						{ id: owner, name: "Owner", email: "batch-owner@example.test" },
						{ id: other, name: "Other", email: "batch-other@example.test" },
					]),
				);
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: "owned", name: "Owned", userId: owner, entitySchemaSlug: "record" },
						{ id: "foreign", userId: other, name: "Foreign", entitySchemaSlug: "record" },
						{ id: "global", name: "Global", entitySchemaSlug: "record" },
					]),
				);
				const found = yield* repository.getByIdsForUser({
					userId: owner,
					entityIds: ["missing", "foreign", "global", "owned", "owned"].map((id) =>
						EntityId.make(id),
					),
				});
				expect([...found.keys()].sort()).toEqual<unknown>(["global", "owned"]);
				expect(found.get(EntityId.make("owned"))).toMatchObject({ name: "Owned", properties: {} });
			}),
		testTimeout,
	);
});

layer(
	EntitiesRepository.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.mock(DefinitionRepository)({
					findUserEntitySchemas: () =>
						Effect.succeed(
							buildDefinitionSnapshot({
								savedViews: [],
								signalSchemas: [],
								calendarSources: [],
								relationshipSchemas: [],
								entitySchemas: [
									{
										icon: "box",
										slug: "tool",
										pluginId: null,
										eventSchemas: [],
										name: { key: "test.tool" },
										propertiesSchema: { fields: {} },
									},
								],
							}).entitySchemas,
						),
				}),
				makePluginRuntime(),
			),
		),
		Layer.provideMerge(isolatedDatabaseLayer("entities_repository_import_match")),
	),
)((test) => {
	test.effect(
		"matches import entities by normalized name, properties, and scope in SQL",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const owner = UserId.make("match-owner");
				const other = UserId.make("match-other");
				yield* session.run((db) =>
					db.insert(tables.user).values([
						{ id: owner, name: "Owner", email: "match-owner@example.test" },
						{ id: other, name: "Other", email: "match-other@example.test" },
					]),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values([
							tool("owned", "  Torque_Wrench (Large) ", "manual", owner),
							tool("owned-electric", "Torque Wrench Large", "electric", owner),
							tool("global", "torque wrench large", "manual", null),
							tool("foreign", "Torque Wrench Large", "manual", other),
						]),
				);
				const find = (input: {
					name: string;
					kind: string;
					scope?: "user" | "global";
					nameNormalization: "slug" | "exact";
				}) =>
					repository.findImportMatch({
						userId: owner,
						name: input.name,
						properties: { kind: input.kind },
						nameNormalization: input.nameNormalization,
						...(input.scope ? { scope: input.scope } : {}),
						entitySchema: { owner: definitionOwner(null), slug: EntitySchemaSlug.make("tool") },
					});
				const slug = { name: "torque-wrench-large", nameNormalization: "slug" as const };
				expect(yield* find({ ...slug, kind: "manual" })).toBe<unknown>("owned");
				expect(yield* find({ ...slug, kind: "manual", scope: "global" })).toBe<unknown>("global");
				expect(yield* find({ ...slug, scope: "global", kind: "electric" })).toBeNull();
				expect(
					yield* find({
						kind: "electric",
						nameNormalization: "exact",
						name: "Torque Wrench Large",
					}),
				).toBe<unknown>("owned-electric");
				expect(
					yield* find({ kind: "manual", nameNormalization: "exact", name: "Torque Wrench Large" }),
				).toBeNull();
			}),
		testTimeout,
	);
});

layer(entityRepositoriesLayer)((test) => {
	test.effect(
		"keeps a non-null populated_at only for flagged population root updates",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const populatedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"));
				const later = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-02T00:00:00.000Z"));
				const plain = EntityId.make("plain-update-entity");
				const flagged = EntityId.make("flagged-update-entity");
				const unpopulated = EntityId.make("flagged-unpopulated-entity");
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: plain, populatedAt, name: "Plain", entitySchemaSlug: "record" },
						{ populatedAt, id: flagged, name: "Flagged", entitySchemaSlug: "record" },
						{ id: unpopulated, name: "Unpopulated", entitySchemaSlug: "record" },
					]),
				);
				const update = (entityId: EntityId, value: Date | null, preservePopulatedAt?: true) =>
					session.transaction(
						repository.updateEntity(new WriteTransaction(), {
							entityId,
							properties: {},
							name: "Updated",
							populatedAt: value,
							...(preservePopulatedAt ? { preservePopulatedAt } : {}),
						}),
					);
				const populatedAtOf = (entityId: EntityId) =>
					session
						.run((db) =>
							db
								.select({ populatedAt: tables.entity.populatedAt })
								.from(tables.entity)
								.where(eq(tables.entity.id, entityId)),
						)
						.pipe(Effect.map(([row]) => row?.populatedAt));

				yield* update(plain, null);
				expect(yield* populatedAtOf(plain)).toBeNull();
				yield* update(flagged, null, true);
				expect(yield* populatedAtOf(flagged)).toEqual(populatedAt);
				yield* update(flagged, later, true);
				expect(yield* populatedAtOf(flagged)).toEqual(populatedAt);
				yield* update(flagged, later);
				expect(yield* populatedAtOf(flagged)).toEqual(later);
				yield* update(unpopulated, later, true);
				expect(yield* populatedAtOf(unpopulated)).toEqual(later);
			}),
		testTimeout,
	);

	test.effect(
		"stamps related population without changing full population or content generation",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const populatedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"));
				const earlier = DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-01T00:00:00.000Z"));
				const root = EntityId.make("related-root");
				yield* session.run((db) =>
					db.insert(tables.entity).values([{ id: root, name: "Root", entitySchemaSlug: "record" }]),
				);

				yield* session.transaction(repository.stampRelatedPopulated(root, populatedAt));
				yield* session.transaction(repository.stampRelatedPopulated(root, earlier));
				yield* session.transaction(repository.invalidateRelatedPopulated(root, earlier, "older"));

				const [stamped] = yield* session.run((db) =>
					db
						.select({
							populatedAt: tables.entity.populatedAt,
							contentGeneration: tables.entity.contentGeneration,
							relatedPopulatedAt: tables.entity.relatedPopulatedAt,
						})
						.from(tables.entity)
						.where(eq(tables.entity.id, root)),
				);
				expect(stamped).toEqual({
					populatedAt: null,
					contentGeneration: 1,
					relatedPopulatedAt: populatedAt,
				});
				yield* session.transaction(
					repository.invalidateRelatedPopulated(root, populatedAt, "current"),
				);
				const [invalidated] = yield* session.run((db) =>
					db
						.select({
							populatedAt: tables.entity.populatedAt,
							contentGeneration: tables.entity.contentGeneration,
							relatedPopulatedAt: tables.entity.relatedPopulatedAt,
						})
						.from(tables.entity)
						.where(eq(tables.entity.id, root)),
				);
				expect(invalidated).toEqual({
					populatedAt: null,
					contentGeneration: 1,
					relatedPopulatedAt: null,
				});
			}),
		testTimeout,
	);

	test.effect(
		"requires the current full-population generation and rejects older claims even while incomplete",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EntitiesRepository;
				const entityId = EntityId.make("related-generation-root");
				const earlier = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"));
				const later = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-02T00:00:00.000Z"));
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({
							id: entityId,
							name: "Root",
							populatedAt: earlier,
							entitySchemaSlug: "record",
						}),
				);
				const holds = (generation: string) =>
					session.transaction(repository.holdsRelatedPopulationGeneration(entityId, generation));
				const read = session
					.run((db) =>
						db
							.select({
								contentGeneration: tables.entity.contentGeneration,
								startedAt: tables.entity.relatedPopulationStartedAt,
								relatedPopulatedAt: tables.entity.relatedPopulatedAt,
								generation: tables.entity.relatedPopulationGeneration,
							})
							.from(tables.entity)
							.where(eq(tables.entity.id, entityId)),
					)
					.pipe(Effect.map(([row]) => row));
				expect(yield* holds("unclaimed")).toBe(false);
				yield* session.transaction(
					repository.invalidateRelatedPopulated(entityId, earlier, "first"),
				);
				expect(yield* holds("first")).toBe(true);
				yield* session.transaction(
					repository.invalidateRelatedPopulated(entityId, later, "second"),
				);
				yield* session.transaction(
					repository.invalidateRelatedPopulated(entityId, earlier, "first"),
				);
				expect(yield* holds("first")).toBe(false);
				expect(yield* holds("second")).toBe(true);
				expect(yield* read).toEqual({
					startedAt: later,
					generation: "second",
					contentGeneration: 1,
					relatedPopulatedAt: null,
				});
				yield* session.transaction(repository.stampRelatedPopulated(entityId, later));
				yield* session.transaction(
					repository.invalidateRelatedPopulated(entityId, later, "same-time-new-owner"),
				);
				expect(yield* holds("second")).toBe(false);
				expect(yield* holds("same-time-new-owner")).toBe(true);
				expect(yield* read).toEqual({
					startedAt: later,
					contentGeneration: 1,
					relatedPopulatedAt: null,
					generation: "same-time-new-owner",
				});
			}),
		testTimeout,
	);
});
