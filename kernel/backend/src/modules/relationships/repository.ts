import { DbError } from "@ryot-io/contract/errors";
import { relationshipEnds } from "@ryot-io/contract/modules/relationships/orientation";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	RelationshipId,
	RelationshipKey,
	RelationshipSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { generateId } from "better-auth";
import { and, asc, eq, getTableName, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { chunksOf } from "effect/Array";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { FoldMarks } from "#modules/derived-values/marks";
import { lockSortedAdvisoryKeys, STATEMENT_CHUNK_SIZE } from "#modules/entities/repository";
import { kernelMembership } from "#platform/db/collection-order";
import { pluginIdWhere } from "#platform/db/definition-owner";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { type PropertyRetirement, retireProperty } from "#platform/db/property-retirement";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";
import * as schema from "#schema/tables/combined";

import { makeCollectionOrderPersistence } from "./collection-order";

type RelationshipRow = RelationshipSnapshotRow & { readonly wasInserted: boolean };

type RelationshipSnapshotRow = Pick<
	typeof schema.relationship.$inferSelect,
	| "id"
	| "key"
	| "createdAt"
	| "updatedAt"
	| "properties"
	| "sourceEntityId"
	| "targetEntityId"
	| "relationshipSchemaSlug"
	| "relationshipSchemaPluginId"
>;

const relationshipIdentityFields = {
	sourceEntityId: EntityId,
	targetEntityId: EntityId,
	key: Schema.optionalKey(RelationshipKey),
	relationshipSchemaSlug: RelationshipSchemaSlug,
	relationshipSchemaPluginId: Schema.NullOr(Schema.String),
};

export const RelationshipIdentityInput = Schema.Union([
	Schema.Struct({ ...relationshipIdentityFields, scope: Schema.Literal("global") }),
	Schema.Struct({ ...relationshipIdentityFields, userId: UserId, scope: Schema.Literal("user") }),
]);

export type RelationshipIdentityInput = typeof RelationshipIdentityInput.Type;

export type CreateRelationshipInput = RelationshipIdentityInput & {
	properties: Record<string, unknown>;
};

export const relationshipMutationLockKey = (input: RelationshipIdentityInput) =>
	JSON.stringify([
		"relationship",
		input.scope,
		input.scope === "user" ? input.userId : "global",
		input.relationshipSchemaPluginId,
		input.relationshipSchemaSlug,
		input.sourceEntityId,
		input.key === undefined ? input.targetEntityId : ["key", input.key],
	]);

const globalRelationshipListFields = {
	relationshipSchemaSlug: RelationshipSchemaSlug,
	relationshipSchemaPluginId: Schema.NullOr(Schema.String),
};

const GlobalRelationshipListInput = Schema.Union([
	Schema.Struct({
		...globalRelationshipListFields,
		type: Schema.Literal("self"),
		entitySchemaSlug: EntitySchemaSlug,
		entitySchemaPluginId: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		...globalRelationshipListFields,
		anchorEntityId: EntityId,
		type: Schema.Literal("anchored"),
		direction: Schema.Literals(["incoming", "outgoing"]),
	}),
]);

export type RelationshipReconciliationListInput = GlobalRelationshipListInput &
	({ scope: "global" } | { scope: "user"; userId: UserId });

type GlobalRelationshipListInput = typeof GlobalRelationshipListInput.Type;

const relationshipSnapshotSelection = {
	id: schema.relationship.id,
	key: schema.relationship.key,
	createdAt: schema.relationship.createdAt,
	updatedAt: schema.relationship.updatedAt,
	properties: schema.relationship.properties,
	sourceEntityId: schema.relationship.sourceEntityId,
	targetEntityId: schema.relationship.targetEntityId,
	relationshipSchemaSlug: schema.relationship.relationshipSchemaSlug,
	relationshipSchemaPluginId: schema.relationship.relationshipSchemaPluginId,
};

const relationshipSnapshotWithProvenanceSelection = {
	...relationshipSnapshotSelection,
	relationshipSchemaPluginId: schema.relationship.relationshipSchemaPluginId,
};

const ownedRelationshipSelection = {
	...relationshipSnapshotSelection,
	userId: schema.relationship.userId,
};

const toRelationship = (row: RelationshipSnapshotRow) => ({
	properties: row.properties,
	id: RelationshipId.make(row.id),
	...(row.key === null ? {} : { key: row.key }),
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
	sourceEntityId: EntityId.make(row.sourceEntityId),
	targetEntityId: EntityId.make(row.targetEntityId),
	relationshipSchemaSlug: RelationshipSchemaSlug.make(row.relationshipSchemaSlug),
	relationshipSchemaPluginId:
		row.relationshipSchemaPluginId === null ? null : PluginId.make(row.relationshipSchemaPluginId),
});

const toSavedRelationship = (row: RelationshipRow) => ({
	...toRelationship(row),
	wasInserted: row.wasInserted,
});

const storedRelationshipKey = (row: RelationshipSnapshotRow & { readonly userId: null | string }) =>
	relationshipMutationLockKey({
		sourceEntityId: EntityId.make(row.sourceEntityId),
		...(row.key === null ? {} : { key: row.key }),
		targetEntityId: EntityId.make(row.targetEntityId),
		relationshipSchemaPluginId: row.relationshipSchemaPluginId,
		relationshipSchemaSlug: RelationshipSchemaSlug.make(row.relationshipSchemaSlug),
		...(row.userId === null
			? { scope: "global" as const }
			: { scope: "user" as const, userId: UserId.make(row.userId) }),
	});

type RelationshipInsertInput = CreateRelationshipInput & {
	readonly createdAt?: Date;
	readonly id?: RelationshipId;
};

const relationshipValues = (input: RelationshipInsertInput) => ({
	key: input.key ?? null,
	createdAt: input.createdAt,
	properties: input.properties,
	sourceEntityId: input.sourceEntityId,
	targetEntityId: input.targetEntityId,
	id: input.id ?? RelationshipId.make(generateId()),
	userId: input.scope === "user" ? input.userId : null,
	relationshipSchemaSlug: input.relationshipSchemaSlug,
	relationshipSchemaPluginId: input.relationshipSchemaPluginId ?? null,
});

const preserveCollectionRank = (properties: ReturnType<typeof sql>) =>
	sql`case when ${sql.raw(kernelMembership(`"${getTableName(schema.relationship)}"`))} then (${properties} - 'rank') || jsonb_build_object('rank', ${schema.relationship.properties} -> 'rank') else ${properties} end`;

const relationshipSchemaPluginWhere = (pluginId: null | string) =>
	pluginIdWhere(schema.relationship.relationshipSchemaPluginId, pluginId);

const relationshipIdentityWhere = (input: RelationshipIdentityInput) =>
	and(
		input.scope === "user"
			? eq(schema.relationship.userId, input.userId)
			: isNull(schema.relationship.userId),
		eq(schema.relationship.sourceEntityId, input.sourceEntityId),
		eq(schema.relationship.relationshipSchemaSlug, input.relationshipSchemaSlug),
		relationshipSchemaPluginWhere(input.relationshipSchemaPluginId),
		input.key === undefined
			? and(
					isNull(schema.relationship.key),
					eq(schema.relationship.targetEntityId, input.targetEntityId),
				)
			: eq(schema.relationship.key, input.key),
	);

const relationshipReconciliationWhere = (input: RelationshipReconciliationListInput) =>
	and(
		input.scope === "user"
			? eq(schema.relationship.userId, input.userId)
			: isNull(schema.relationship.userId),
		eq(schema.relationship.relationshipSchemaSlug, input.relationshipSchemaSlug),
		relationshipSchemaPluginWhere(input.relationshipSchemaPluginId),
		input.type === "self"
			? and(
					eq(schema.relationship.sourceEntityId, schema.relationship.targetEntityId),
					inArray(
						schema.relationship.sourceEntityId,
						sql`(select ${schema.entity.id} from ${schema.entity} where ${and(
							eq(schema.entity.entitySchemaSlug, input.entitySchemaSlug),
							pluginIdWhere(schema.entity.entitySchemaPluginId, input.entitySchemaPluginId),
						)})`,
					),
				)
			: eq(
					schema.relationship[`${relationshipEnds(input.direction).anchor}EntityId`],
					input.anchorEntityId,
				),
	);

const relationshipReconciliationLockKey = (input: RelationshipReconciliationListInput) =>
	JSON.stringify([
		"relationship-reconciliation",
		input.scope,
		input.scope === "user" ? input.userId : "global",
		input.relationshipSchemaPluginId ?? "kernel",
		input.relationshipSchemaSlug,
		input.type,
		input.type === "anchored" ? input.direction : input.entitySchemaSlug,
		input.type === "anchored" ? input.anchorEntityId : input.entitySchemaPluginId,
	]);

export class RelationshipsRepository extends Context.Service<RelationshipsRepository>()(
	"@ryot-io/kernel-backend/modules/relationships/repository/RelationshipsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const folds = yield* FoldMarks.make;
			const markSources = (
				transaction: WriteTransaction,
				rows: ReadonlyArray<{ readonly userId: null | string; readonly sourceEntityId: string }>,
			) =>
				folds.markRefolds(
					transaction,
					rows.flatMap((row) =>
						row.userId === null
							? []
							: [{ userId: UserId.make(row.userId), entityId: EntityId.make(row.sourceEntityId) }],
					),
				);
			const collectionOrder = makeCollectionOrderPersistence(session);
			const findRelationship = Effect.fn("RelationshipsRepository.findRelationship")(function* (
				input: RelationshipIdentityInput,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select(relationshipSnapshotSelection)
						.from(schema.relationship)
						.where(relationshipIdentityWhere(input))
						.limit(1)
						.for("update"),
				);
				return row ? toRelationship(row) : null;
			});
			const findRelationships = Effect.fn("RelationshipsRepository.findRelationships")(function* (
				inputs: ReadonlyArray<RelationshipIdentityInput>,
			) {
				const rows = yield* Effect.forEach(chunksOf(inputs, STATEMENT_CHUNK_SIZE), (chunk) =>
					session.run((db) =>
						db
							.select(ownedRelationshipSelection)
							.from(schema.relationship)
							.where(or(...chunk.map(relationshipIdentityWhere)))
							.orderBy(asc(schema.relationship.id))
							.for("update"),
					),
				);
				return new Map(rows.flat().map((row) => [storedRelationshipKey(row), toRelationship(row)]));
			});
			const findUserRelationshipsById = Effect.fn(
				"RelationshipsRepository.findUserRelationshipsById",
			)(function* (userId: UserId, relationshipIds: ReadonlyArray<RelationshipId>) {
				const rows = yield* Effect.forEach(chunksOf(relationshipIds, STATEMENT_CHUNK_SIZE), (ids) =>
					session.run((db) =>
						db
							.select(relationshipSnapshotWithProvenanceSelection)
							.from(schema.relationship)
							.where(
								and(eq(schema.relationship.userId, userId), inArray(schema.relationship.id, ids)),
							),
					),
				);
				return new Map(
					rows.flat().map((row) => [RelationshipId.make(row.id), toRelationship(row)] as const),
				);
			});
			const lockRelationshipMutations = Effect.fn(
				"RelationshipsRepository.lockRelationshipMutations",
			)(function* (inputs: ReadonlyArray<RelationshipIdentityInput>) {
				yield* collectionOrder.lock(inputs);
				yield* lockSortedAdvisoryKeys(
					session,
					inputs.map(relationshipMutationLockKey),
					sql`hashtextextended(k, 0)`,
				);
			});
			const listUserRelationshipsForBackup = Effect.fn(
				"RelationshipsRepository.listUserRelationshipsForBackup",
			)(function* (userId: UserId, page?: { limit: number; afterId?: string | undefined }) {
				return yield* session.run((db) => {
					const query = db
						.select(relationshipSnapshotWithProvenanceSelection)
						.from(schema.relationship)
						.where(
							and(
								eq(schema.relationship.userId, userId),
								page?.afterId === undefined ? undefined : gt(schema.relationship.id, page.afterId),
							),
						)
						.orderBy(asc(schema.relationship.id));
					return page === undefined ? query : query.limit(page.limit);
				});
			});

			const findRelationshipProperties = Effect.fn(
				"RelationshipsRepository.findRelationshipProperties",
			)(function* (input: {
				userId: UserId;
				sourceEntityId: EntityId;
				targetEntityId: EntityId;
				relationshipSchemaPluginId: null | string;
				relationshipSchemaSlug: RelationshipSchemaSlug;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.select({ properties: schema.relationship.properties })
						.from(schema.relationship)
						.where(relationshipIdentityWhere({ ...input, scope: "user" }))
						.limit(1)
						.for("update"),
				);
				return row?.properties ?? null;
			});

			const insertMany = Effect.fn("RelationshipsRepository.insertMany")(function* (
				inputs: ReadonlyArray<RelationshipInsertInput>,
			) {
				const values = inputs.map(relationshipValues);
				const rows = yield* Effect.forEach(chunksOf(values, INSERT_BATCH_ROWS), (chunk) =>
					session.run((db) =>
						insertRows(db, schema.relationship, chunk)
							.onConflictDoNothing()
							.returning({
								id: schema.relationship.id,
								createdAt: schema.relationship.createdAt,
								updatedAt: schema.relationship.updatedAt,
							}),
					),
				);
				const inserted = new Map(rows.flat().map((row) => [row.id, row]));
				return values.flatMap((value) => {
					const row = inserted.get(value.id);
					inserted.delete(value.id);
					return row ? [{ ...value, ...row, wasInserted: true }] : [];
				});
			});

			const createRelationships = Effect.fn("RelationshipsRepository.createRelationships")(
				function* (transaction: WriteTransaction, inputs: ReadonlyArray<CreateRelationshipInput>) {
					const inserted = yield* insertMany(yield* collectionOrder.prepareCreates(inputs));
					yield* markSources(transaction, inserted);
					const saved = new Map(
						inserted.map((row) => [storedRelationshipKey(row), toSavedRelationship(row)]),
					);
					const conflicted = inputs.filter(
						(input) => !saved.has(relationshipMutationLockKey(input)),
					);
					const existing = yield* findRelationships(conflicted);
					for (const input of conflicted) {
						const key = relationshipMutationLockKey(input);
						const row = existing.get(key);
						if (!row) {
							return yield* new DbError({ message: "Relationship insert conflict but not found" });
						}
						saved.set(key, { ...row, wasInserted: false });
					}
					return saved;
				},
			);

			const createRelationship = Effect.fn("RelationshipsRepository.createRelationship")(function* (
				transaction: WriteTransaction,
				input: CreateRelationshipInput,
			) {
				const saved = (yield* createRelationships(transaction, [input])).get(
					relationshipMutationLockKey(input),
				);
				return saved ?? (yield* Effect.die("Missing relationship create input"));
			});

			const updateRelationshipsById = Effect.fn("RelationshipsRepository.updateRelationshipsById")(
				function* (
					updates: ReadonlyArray<{
						id: RelationshipId;
						targetEntityId: EntityId;
						properties: Record<string, unknown>;
					}>,
				) {
					const rows = yield* Effect.forEach(chunksOf(updates, STATEMENT_CHUNK_SIZE), (chunk) =>
						session.run((db) =>
							db
								.update(schema.relationship)
								.set({
									targetEntityId: sql`(case ${schema.relationship.id} ${sql.join(
										chunk.map(({ id, targetEntityId }) => sql`when ${id} then ${targetEntityId}`),
										sql` `,
									)} end)`,
									properties: preserveCollectionRank(
										sql`(case ${schema.relationship.id} ${sql.join(
											chunk.map(
												({ id, properties }) =>
													sql`when ${id} then ${JSON.stringify(properties)}::jsonb`,
											),
											sql` `,
										)} end)`,
									),
								})
								.where(
									inArray(
										schema.relationship.id,
										chunk.map(({ id }) => id),
									),
								)
								.returning(relationshipSnapshotSelection),
						),
					);
					return new Map(
						rows
							.flat()
							.map((row) => [
								RelationshipId.make(row.id),
								toSavedRelationship({ ...row, wasInserted: false }),
							]),
					);
				},
			);

			const deleteRelationshipsById = Effect.fn("RelationshipsRepository.deleteRelationshipsById")(
				function* (ids: ReadonlyArray<RelationshipId>) {
					const rows = yield* Effect.forEach(chunksOf(ids, STATEMENT_CHUNK_SIZE), (chunk) =>
						session.run((db) =>
							db
								.delete(schema.relationship)
								.where(inArray(schema.relationship.id, chunk))
								.returning(relationshipSnapshotSelection),
						),
					);
					return new Map(
						rows.flat().map((row) => [RelationshipId.make(row.id), toRelationship(row)]),
					);
				},
			);

			const listUserRelationshipsForEntity = Effect.fn(
				"RelationshipsRepository.listUserRelationshipsForEntity",
			)(function* (input: { userId: UserId; entityId: EntityId }) {
				const rows = yield* session.run((db) =>
					db
						.select(relationshipSnapshotSelection)
						.from(schema.relationship)
						.where(
							and(
								eq(schema.relationship.userId, input.userId),
								or(
									eq(schema.relationship.sourceEntityId, input.entityId),
									eq(schema.relationship.targetEntityId, input.entityId),
								),
							),
						)
						.for("update"),
				);

				return rows.map(toRelationship);
			});
			const listUserEditorRelationships = Effect.fn(
				"RelationshipsRepository.listUserEditorRelationships",
			)(function* (input: {
				lock: boolean;
				userId: UserId;
				entityId: EntityId;
				pluginId: null | string;
				outgoingSlugs: ReadonlyArray<RelationshipSchemaSlug>;
				incomingSlugs: ReadonlyArray<RelationshipSchemaSlug>;
			}) {
				const ends = [
					...(input.outgoingSlugs.length === 0
						? []
						: [
								and(
									eq(schema.relationship.sourceEntityId, input.entityId),
									inArray(schema.relationship.relationshipSchemaSlug, [...input.outgoingSlugs]),
								),
							]),
					...(input.incomingSlugs.length === 0
						? []
						: [
								and(
									eq(schema.relationship.targetEntityId, input.entityId),
									inArray(schema.relationship.relationshipSchemaSlug, [...input.incomingSlugs]),
								),
							]),
				];
				if (ends.length === 0) {
					return [];
				}
				const rows = yield* session.run((db) => {
					const query = db
						.select(relationshipSnapshotSelection)
						.from(schema.relationship)
						.where(
							and(
								eq(schema.relationship.userId, input.userId),
								relationshipSchemaPluginWhere(input.pluginId),
								or(...ends),
							),
						)
						.orderBy(
							asc(schema.relationship.relationshipSchemaSlug),
							asc(schema.relationship.sourceEntityId),
							asc(schema.relationship.targetEntityId),
						);
					return input.lock ? query.for("update") : query;
				});
				return rows.map(toRelationship);
			});
			const listUserRelationshipsForEntitiesWithProvenance = Effect.fn(
				"RelationshipsRepository.listUserRelationshipsForEntitiesWithProvenance",
			)(function* (input: { userId: UserId; entityIds: ReadonlyArray<EntityId> }) {
				const rows = yield* Effect.forEach(
					chunksOf(input.entityIds, STATEMENT_CHUNK_SIZE),
					(entityIds) =>
						session.run((db) =>
							db
								.select(relationshipSnapshotWithProvenanceSelection)
								.from(schema.relationship)
								.where(
									and(
										eq(schema.relationship.userId, input.userId),
										or(
											inArray(schema.relationship.sourceEntityId, entityIds),
											inArray(schema.relationship.targetEntityId, entityIds),
										),
									),
								)
								.orderBy(asc(schema.relationship.id))
								.for("update"),
						),
				);
				const byId = new Map(rows.flat().map((row) => [row.id, row]));
				return [...byId.values()]
					.sort((left, right) => compareCodeUnits(left.id, right.id))
					.map(toRelationship);
			});

			const listEnabledOwnersForSubject = Effect.fn(
				"RelationshipsRepository.listEnabledOwnersForSubject",
			)(function* (input: {
				subjectEntityId: EntityId;
				subjectSide: "source" | "target";
				relationshipSchemaPluginId: null | string;
				relationshipSchemaSlug: RelationshipSchemaSlug;
			}) {
				const rows = yield* session.run((db) =>
					db
						.selectDistinct({ userId: schema.relationship.userId })
						.from(schema.relationship)
						.innerJoin(schema.user, eq(schema.user.id, schema.relationship.userId))
						.where(
							and(
								isNotNull(schema.relationship.userId),
								isNull(schema.user.disabledAt),
								eq(schema.relationship.relationshipSchemaSlug, input.relationshipSchemaSlug),
								relationshipSchemaPluginWhere(input.relationshipSchemaPluginId),
								eq(
									input.subjectSide === "source"
										? schema.relationship.sourceEntityId
										: schema.relationship.targetEntityId,
									input.subjectEntityId,
								),
							),
						)
						.orderBy(asc(schema.relationship.userId)),
				);
				return rows.flatMap((row) => (row.userId ? [UserId.make(row.userId)] : []));
			});

			const listRelationshipsForReconciliation = Effect.fn(
				"RelationshipsRepository.listRelationshipsForReconciliation",
			)(function* (input: RelationshipReconciliationListInput) {
				yield* session.run((db) =>
					db.execute(
						sql`select pg_advisory_xact_lock(hashtextextended(${relationshipReconciliationLockKey(input)}, 0))`,
					),
				);
				const rows = yield* session.run((db) =>
					db
						.select(relationshipSnapshotSelection)
						.from(schema.relationship)
						.where(relationshipReconciliationWhere(input))
						.orderBy(asc(schema.relationship.id))
						.for("update"),
				);

				return rows.map(toRelationship);
			});
			const listGlobalRelationships = (input: GlobalRelationshipListInput) =>
				listRelationshipsForReconciliation({ ...input, scope: "global" });

			/**
			 * Retires every user's relationships of one plugin schema: deletes them, or rewrites one
			 * property. Answers how many it deleted or rewrote.
			 */
			const writeRetirement = Effect.fn("RelationshipsRepository.writeRetirement")(function* (
				target: { readonly slug: string; readonly pluginId: string },
				retirement: PropertyRetirement | { readonly kind: "type-removed" },
			) {
				yield* session.requireTransaction.pipe(
					Effect.mapError(
						() =>
							new DbError({ message: "Relationship retirements require an active transaction" }),
					),
				);
				const where = and(
					eq(schema.relationship.relationshipSchemaPluginId, target.pluginId),
					eq(schema.relationship.relationshipSchemaSlug, target.slug),
				);
				if (retirement.kind === "type-removed") {
					const deleted = yield* session.run((db) =>
						db.delete(schema.relationship).where(where).returning({ id: schema.relationship.id }),
					);
					return deleted.length;
				}
				const rewritten = yield* retireProperty(
					session,
					{
						where,
						table: schema.relationship,
						id: schema.relationship.id,
						properties: schema.relationship.properties,
					},
					retirement,
					(properties, rewrite) =>
						session.run((db) =>
							db
								.update(schema.relationship)
								.set({ properties })
								.where(rewrite)
								.returning({ id: schema.relationship.id }),
						),
				);
				return rewritten.length;
			});

			return {
				insertMany,
				writeRetirement,
				findRelationship,
				findRelationships,
				createRelationship,
				createRelationships,
				updateRelationshipsById,
				deleteRelationshipsById,
				listGlobalRelationships,
				findUserRelationshipsById,
				lockRelationshipMutations,
				findRelationshipProperties,
				listEnabledOwnersForSubject,
				listUserEditorRelationships,
				listUserRelationshipsForEntity,
				listUserRelationshipsForBackup,
				listRelationshipsForReconciliation,
				lockCollectionOrders: collectionOrder.lock,
				moveCollectionMember: collectionOrder.move,
				listUserRelationshipsForEntitiesWithProvenance,
				isCollectionMemberAt: collectionOrder.isMemberAt,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
