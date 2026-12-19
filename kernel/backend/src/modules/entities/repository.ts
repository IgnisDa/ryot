import { DbError } from "@ryot-io/contract/errors";
import {
	definitionKey,
	type EntitySchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	EntityId,
	EntitySchemaSlug,
	SandboxProviderId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { slugify } from "@ryot-io/ts-utils/slug";
import { generateId } from "better-auth";
import { and, asc, count, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { chunksOf } from "effect/Array";

import { notHiddenFrom } from "#modules/content-reports/repository";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import {
	PluginRuntimeResolver,
	PluginRuntimeResolverLive,
} from "#modules/plugins/catalog/runtime-resolver";
import { kernelMembership } from "#platform/db/collection-order";
import { pluginIdWhere } from "#platform/db/definition-owner";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { type PropertyRetirement, retireProperty } from "#platform/db/property-retirement";
import { DatabaseSession } from "#platform/db/session";
import type { WriteScope, WriteTransaction } from "#platform/db/write-transaction";
import { slugSql } from "#platform/slug";
import * as schema from "#schema/tables/combined";

import {
	type EntitySchemaScope,
	entitySelection,
	entityVisibleToUserClause,
	toListedEntity,
} from "./repository-support";
import { retainedCheckAfter } from "./retention/repository";

export type InsertEntityInput = InsertEntityInputBase & { properties: Record<string, unknown> };

type StoredEntity = ReturnType<typeof toListedEntity>;

type GlobalEntityProvenanceScopeInput = {
	providerId: SandboxProviderId;
	entitySchemaSlug: EntitySchemaSlug;
	entitySchemaPluginId: null | string;
};

type UpdateEntityInput = {
	name: string;
	entityId: EntityId;
	populatedAt: Date | null;
	preservePopulatedAt?: boolean;
	properties: Record<string, unknown>;
};

type ProviderEntityMutationLockInput = ({ scope: "global" } | { scope: "user"; userId: UserId }) & {
	externalId: string;
	providerId: SandboxProviderId;
	entitySchemaSlug: EntitySchemaSlug;
	entitySchemaPluginId: null | string;
};

type InsertEntityInputBase = {
	name: string;
	id?: EntityId;
	createdAt?: Date;
	updatedAt?: Date;
	entitySchemaSlug: EntitySchemaSlug;
	entitySchemaPluginId: null | string;
} & (
	| {
			scope: "global";
			populatedAt: Date | null;
			externalId?: string | undefined;
			providerId?: undefined | SandboxProviderId;
	  }
	| {
			scope: "user";
			userId: UserId;
			populatedAt?: Date | null;
			externalId?: string | undefined;
			providerId?: undefined | SandboxProviderId;
	  }
);
export const STATEMENT_CHUNK_SIZE = 1_000;

/** A plugin entity schema whose stored entities a schema change retires. */
export type RetiredEntitySchema = { readonly slug: string; readonly pluginId: string };

const retiredEntitySchemaWhere = (target: RetiredEntitySchema) =>
	and(
		eq(schema.entity.entitySchemaPluginId, target.pluginId),
		eq(schema.entity.entitySchemaSlug, target.slug),
	);

export type MutationEntity = { entity: StoredEntity; userId: null | UserId };

export const lockSortedAdvisoryKeys = Effect.fnUntraced(function* (
	session: DatabaseSession["Service"],
	keys: ReadonlyArray<string>,
	hash: SQL,
) {
	for (const chunk of chunksOf([...new Set(keys)].sort(), STATEMENT_CHUNK_SIZE)) {
		yield* session.run((db) =>
			db.execute(
				sql`select pg_advisory_xact_lock(${hash}) from unnest(array[${sql.join(
					chunk.map((key) => sql`${key}`),
					sql`, `,
				)}]::text[]) with ordinality t(k, n) order by n`,
			),
		);
	}
});

export const providerEntityMutationLockKey = (input: ProviderEntityMutationLockInput) =>
	JSON.stringify([
		"provider-entity",
		input.scope,
		input.scope === "user" ? input.userId : "global",
		input.entitySchemaPluginId,
		input.entitySchemaSlug,
		input.providerId,
		input.externalId,
	]);

export type PortableEntityRecord = {
	readonly provider: null | { readonly pluginId: string; readonly providerSlug: string };
} & Pick<
	typeof schema.entity.$inferSelect,
	| "id"
	| "name"
	| "createdAt"
	| "updatedAt"
	| "properties"
	| "externalId"
	| "populatedAt"
	| "entitySchemaSlug"
	| "entitySchemaPluginId"
>;

const portableEntitySelection = {
	id: schema.entity.id,
	name: schema.entity.name,
	providerPluginId: schema.plugin.id,
	createdAt: schema.entity.createdAt,
	updatedAt: schema.entity.updatedAt,
	properties: schema.entity.properties,
	externalId: schema.entity.externalId,
	populatedAt: schema.entity.populatedAt,
	providerSlug: schema.sandboxProvider.slug,
	entitySchemaSlug: schema.entity.entitySchemaSlug,
	entitySchemaPluginId: schema.entity.entitySchemaPluginId,
};

const portableDependencySelection = {
	...portableEntitySelection,
	properties: sql<Record<string, unknown>>`case
		when ${schema.entity.externalId} is not null and (
			(${schema.entity.providerId} is null and ${schema.entity.entitySchemaPluginId} is not null)
			or ${schema.sandboxProvider.rootEntitySchemaSlug} = ${schema.entity.entitySchemaSlug}
		) then '{}'::jsonb else ${schema.entity.properties} end`,
};

const toPortableEntity = (
	row: Omit<PortableEntityRecord, "provider"> & {
		readonly providerSlug: null | string;
		readonly providerPluginId: null | string;
	},
): PortableEntityRecord => {
	const { providerSlug, providerPluginId, ...entity } = row;
	return {
		...entity,
		provider:
			providerSlug === null || providerPluginId === null
				? null
				: { providerSlug, pluginId: providerPluginId },
	};
};

const entitySchemaPluginWhere = (pluginId: null | string) =>
	pluginIdWhere(schema.entity.entitySchemaPluginId, pluginId);

type FindEntityByExternalIdInput = ({ scope: "global" } | { scope: "user"; userId: UserId }) & {
	externalId: string;
	providerId: SandboxProviderId;
	entitySchemaSlug: EntitySchemaSlug;
	entitySchemaPluginId: null | string;
};

const externalIdentityWhere = (input: FindEntityByExternalIdInput) =>
	and(
		input.scope === "user" ? eq(schema.entity.userId, input.userId) : isNull(schema.entity.userId),
		eq(schema.entity.externalId, input.externalId),
		eq(schema.entity.entitySchemaSlug, input.entitySchemaSlug),
		eq(schema.entity.providerId, input.providerId),
		entitySchemaPluginWhere(input.entitySchemaPluginId),
	);

const findEntityByExternalIdWithSession = (
	session: DatabaseSession["Service"],
	input: FindEntityByExternalIdInput,
) =>
	Effect.gen(function* () {
		const [row] = yield* session.run((db) =>
			db.select(entitySelection).from(schema.entity).where(externalIdentityWhere(input)).limit(1),
		);

		return row ? toListedEntity(row) : null;
	});

const findPopulationTargetWithSession = (
	session: DatabaseSession["Service"],
	input: FindEntityByExternalIdInput,
) =>
	Effect.gen(function* () {
		const [row] = yield* session.run((db) =>
			db
				.select({ ...entitySelection, relatedPopulatedAt: schema.entity.relatedPopulatedAt })
				.from(schema.entity)
				.where(externalIdentityWhere(input))
				.limit(1),
		);
		return row
			? { entity: toListedEntity(row), relatedPopulated: row.relatedPopulatedAt !== null }
			: null;
	});

export const provenanceScopeKey = (input: GlobalEntityProvenanceScopeInput) =>
	stableStringify([
		"global-entities",
		input.entitySchemaPluginId,
		input.entitySchemaSlug,
		input.providerId,
	]);

const provenanceScopeWhere = (input: GlobalEntityProvenanceScopeInput) =>
	and(
		eq(schema.entity.entitySchemaSlug, input.entitySchemaSlug),
		eq(schema.entity.providerId, input.providerId),
		entitySchemaPluginWhere(input.entitySchemaPluginId),
	);

export const ensureScopeKey = (input: {
	entitySchemaSlug: EntitySchemaSlug;
	entitySchemaPluginId: null | string;
}) => stableStringify([input.entitySchemaSlug, input.entitySchemaPluginId]);

const entityValues = (input: InsertEntityInput) => ({
	name: input.name,
	createdAt: input.createdAt,
	properties: input.properties,
	externalId: input.externalId ?? null,
	providerId: input.providerId ?? null,
	entitySchemaSlug: input.entitySchemaSlug,
	id: input.id ?? EntityId.make(generateId()),
	updatedAt: input.updatedAt ?? input.createdAt,
	entitySchemaPluginId: input.entitySchemaPluginId ?? null,
	...(input.scope === "global"
		? { userId: null, populatedAt: input.populatedAt }
		: { userId: input.userId, populatedAt: input.populatedAt ?? null }),
});

export class EntitiesRepository extends Context.Service<EntitiesRepository>()(
	"@ryot-io/kernel-backend/modules/entities/repository/EntitiesRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const folds = yield* FoldMarks.make;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const definitions = yield* DefinitionRepository;
			const lockSchemaCatalog = pluginRuntime.lockCatalog;
			const findEntityByExternalId = (input: FindEntityByExternalIdInput) =>
				findEntityByExternalIdWithSession(session, input);
			const findPopulationTarget = (input: FindEntityByExternalIdInput) =>
				findPopulationTargetWithSession(session, input);
			const findUserEntitySchema = Effect.fn(function* (
				userId: UserId,
				reference: EntitySchemaReference,
				writeScope?: WriteScope,
			) {
				return (
					(yield* definitions.findUserEntitySchemas(userId, [reference], writeScope))[
						definitionKey("entity", reference.owner, reference.slug)
					] ?? null
				);
			});
			const lockProviderEntityMutations = Effect.fn(
				"EntitiesRepository.lockProviderEntityMutations",
			)(function* (inputs: ReadonlyArray<ProviderEntityMutationLockInput>) {
				yield* lockSortedAdvisoryKeys(
					session,
					inputs.map(providerEntityMutationLockKey),
					sql`hashtextextended(k, 0)`,
				);
			});
			const findEntitiesByExternalIds = Effect.fn("EntitiesRepository.findEntitiesByExternalIds")(
				function* (inputs: ReadonlyArray<FindEntityByExternalIdInput>) {
					const rows = yield* Effect.forEach(chunksOf(inputs, STATEMENT_CHUNK_SIZE), (chunk) =>
						session.run((db) =>
							db
								.select({ ...entitySelection, userId: schema.entity.userId })
								.from(schema.entity)
								.where(or(...chunk.map(externalIdentityWhere))),
						),
					).pipe(Effect.map((chunks) => chunks.flat()));
					return new Map(
						rows.flatMap(({ userId, ...row }) =>
							row.externalId === null || row.providerId === null
								? []
								: [
										[
											providerEntityMutationLockKey({
												externalId: row.externalId,
												entitySchemaPluginId: row.entitySchemaPluginId,
												providerId: SandboxProviderId.make(row.providerId),
												entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
												...(userId === null
													? { scope: "global" as const }
													: { scope: "user" as const, userId: UserId.make(userId) }),
											}),
											toListedEntity(row),
										] as const,
									],
						),
					);
				},
			);
			const lockEntityReferencesByIds = Effect.fn("EntitiesRepository.lockEntityReferencesByIds")(
				function* (entityIds: ReadonlyArray<EntityId>) {
					for (const ids of chunksOf([...new Set(entityIds)].sort(), STATEMENT_CHUNK_SIZE)) {
						yield* session.run((db) =>
							db
								.select({ id: schema.entity.id })
								.from(schema.entity)
								.where(inArray(schema.entity.id, ids))
								.orderBy(sql`${schema.entity.id} collate "C"`)
								.for("key share"),
						);
					}
				},
			);
			const lockUserDataReferences = Effect.fn("EntitiesRepository.lockUserDataReferences")(
				function* (entityIds: ReadonlyArray<EntityId>) {
					for (const ids of chunksOf([...new Set(entityIds)].sort(), STATEMENT_CHUNK_SIZE)) {
						yield* session.run((db) =>
							db
								.select({ id: schema.entity.id })
								.from(schema.entity)
								.where(inArray(schema.entity.id, ids))
								.orderBy(sql`${schema.entity.id} collate "C"`)
								.for("update"),
						);
					}
				},
			);
			const findImportMatch = Effect.fn("EntitiesRepository.findImportMatch")(function* (
				input: {
					name: string;
					userId: UserId;
					prefer?: EntityId;
					scope?: "user" | "global";
					nameNormalization: "slug" | "exact";
					entitySchema: EntitySchemaReference;
					properties: Readonly<Record<string, unknown>>;
				},
				writeScope?: WriteScope,
			) {
				const definition = yield* findUserEntitySchema(
					input.userId,
					input.entitySchema,
					writeScope,
				);
				if (!definition) {
					return null;
				}
				let scope = entityVisibleToUserClause(input.userId);
				if (input.scope === "user") {
					scope = eq(schema.entity.userId, input.userId);
				} else if (input.scope === "global") {
					scope = isNull(schema.entity.userId);
				}
				const [row] = yield* session.run((db) =>
					db
						.select({ id: schema.entity.id })
						.from(schema.entity)
						.where(
							and(
								scope,
								eq(schema.entity.entitySchemaSlug, input.entitySchema.slug),
								entitySchemaPluginWhere(definition.pluginId),
								input.nameNormalization === "slug"
									? sql`${slugSql(schema.entity.name)} = ${slugify(input.name)}`
									: eq(schema.entity.name, input.name),
								...Object.entries(input.properties).map(
									([key, value]) =>
										sql`${schema.entity.properties} -> ${key} = ${JSON.stringify(value)}::jsonb`,
								),
							),
						)
						.orderBy(
							...(input.prefer === undefined
								? []
								: [sql`case when ${schema.entity.id} = ${input.prefer} then 0 else 1 end`]),
							sql`case when ${schema.entity.userId} = ${input.userId} then 0 else 1 end`,
							asc(schema.entity.name),
							asc(schema.entity.createdAt),
						)
						.limit(1),
				);
				return row ? EntityId.make(row.id) : null;
			});

			const listEntityReferencesByIds = Effect.fn("EntitiesRepository.listEntityReferencesByIds")(
				function* (entityIds: ReadonlyArray<EntityId>) {
					if (entityIds.length === 0) {
						return [];
					}

					const rows = yield* session.run((db) =>
						db
							.select({
								id: schema.entity.id,
								name: schema.entity.name,
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.entity)
							.where(inArray(schema.entity.id, [...entityIds]))
							.orderBy(asc(schema.entity.id)),
					);

					return rows.map((row) => ({
						name: row.name,
						id: EntityId.make(row.id),
						entitySchemaSlug: row.entitySchemaSlug,
						entitySchemaPluginId: row.entitySchemaPluginId,
					}));
				},
			);
			const listUserEntitiesForBackup = Effect.fn("EntitiesRepository.listUserEntitiesForBackup")(
				function* (userId: UserId, page?: { limit: number; afterId?: string | undefined }) {
					const rows = yield* session.run((db) => {
						const query = db
							.select(portableEntitySelection)
							.from(schema.entity)
							.leftJoin(
								schema.sandboxProvider,
								eq(schema.entity.providerId, schema.sandboxProvider.id),
							)
							.leftJoin(schema.plugin, eq(schema.plugin.id, schema.sandboxProvider.pluginId))
							.where(
								and(
									eq(schema.entity.userId, userId),
									page?.afterId === undefined ? undefined : gt(schema.entity.id, page.afterId),
								),
							)
							.orderBy(asc(schema.entity.id));
						return page === undefined ? query : query.limit(page.limit);
					});
					return rows.map(toPortableEntity);
				},
			);

			const listGlobalEntitiesByIdsForBackup = Effect.fn(
				"EntitiesRepository.listGlobalEntitiesByIdsForBackup",
			)(function* (entityIds: ReadonlyArray<EntityId>) {
				if (entityIds.length === 0) {
					return [];
				}
				const rows = yield* session.run((db) =>
					db
						.select(portableDependencySelection)
						.from(schema.entity)
						.leftJoin(
							schema.sandboxProvider,
							eq(schema.entity.providerId, schema.sandboxProvider.id),
						)
						.leftJoin(schema.plugin, eq(schema.plugin.id, schema.sandboxProvider.pluginId))
						.where(and(isNull(schema.entity.userId), inArray(schema.entity.id, [...entityIds])))
						.orderBy(asc(schema.entity.id)),
				);
				return rows.map(toPortableEntity);
			});

			const findEntitySchemaForUser = Effect.fn("EntitiesRepository.findEntitySchemaForUser")(
				function* (
					input: { userId: UserId; entitySchema: EntitySchemaReference },
					writeScope?: WriteScope,
				) {
					const definition = yield* findUserEntitySchema(
						input.userId,
						input.entitySchema,
						writeScope,
					);
					const scope: null | EntitySchemaScope = definition
						? {
								userId: null,
								slug: definition.slug,
								pluginId: definition.pluginId,
								isBuiltin: definition.pluginId === null,
								id: EntitySchemaSlug.make(definition.slug),
								propertiesSchema: definition.propertiesSchema,
							}
						: null;
					return scope;
				},
			);

			const findUserEntityWithoutProvenance = Effect.fn(
				"EntitiesRepository.findUserEntityWithoutProvenance",
			)(function* (input: {
				userId: UserId;
				entitySchemaSlug: EntitySchemaSlug;
				entitySchemaPluginId: null | string;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.select(entitySelection)
						.from(schema.entity)
						.where(
							and(
								eq(schema.entity.userId, input.userId),
								eq(schema.entity.entitySchemaSlug, input.entitySchemaSlug),
								entitySchemaPluginWhere(input.entitySchemaPluginId),
								isNull(schema.entity.externalId),
								isNull(schema.entity.providerId),
							),
						)
						.orderBy(asc(schema.entity.createdAt), asc(schema.entity.id))
						.limit(1),
				);
				return row ? toListedEntity(row) : null;
			});

			const findUserEntitiesWithoutProvenance = Effect.fn(
				"EntitiesRepository.findUserEntitiesWithoutProvenance",
			)(function* (input: {
				userId: UserId;
				scopes: ReadonlyArray<{
					entitySchemaSlug: EntitySchemaSlug;
					entitySchemaPluginId: null | string;
				}>;
			}) {
				if (input.scopes.length === 0) {
					return new Map<string, StoredEntity>();
				}
				const rows = yield* session.run((db) =>
					db
						.selectDistinctOn(
							[schema.entity.entitySchemaSlug, schema.entity.entitySchemaPluginId],
							entitySelection,
						)
						.from(schema.entity)
						.where(
							and(
								eq(schema.entity.userId, input.userId),
								or(
									...input.scopes.map((scope) =>
										and(
											eq(schema.entity.entitySchemaSlug, scope.entitySchemaSlug),
											entitySchemaPluginWhere(scope.entitySchemaPluginId),
										),
									),
								),
								isNull(schema.entity.externalId),
								isNull(schema.entity.providerId),
							),
						)
						.orderBy(
							asc(schema.entity.entitySchemaSlug),
							asc(schema.entity.entitySchemaPluginId),
							asc(schema.entity.createdAt),
							asc(schema.entity.id),
						),
				);
				return new Map(
					rows.map((row) => [
						ensureScopeKey({
							entitySchemaPluginId: row.entitySchemaPluginId,
							entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
						}),
						toListedEntity(row),
					]),
				);
			});

			const lockUserEntityEnsureScopes = Effect.fn("EntitiesRepository.lockUserEntityEnsureScopes")(
				function* (input: { userId: UserId; entitySchemas: ReadonlyArray<EntitySchemaReference> }) {
					yield* lockSortedAdvisoryKeys(
						session,
						input.entitySchemas.map((reference) =>
							stableStringify([
								"user-entity:ensure",
								input.userId,
								definitionKey("entity", reference.owner, reference.slug),
							]),
						),
						sql`hashtext(k)`,
					);
				},
			);

			const listEntityScopes = (where: SQL | undefined) =>
				session
					.run((db) =>
						db
							.select({
								entityId: schema.entity.id,
								entityName: schema.entity.name,
								entityUserId: schema.entity.userId,
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.entity)
							.where(where),
					)
					.pipe(
						Effect.map((rows) =>
							rows.map((row) => ({
								...row,
								entityId: EntityId.make(row.entityId),
								isBuiltin: row.entitySchemaPluginId === null,
								entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
								entityUserId: row.entityUserId ? UserId.make(row.entityUserId) : null,
							})),
						),
					);
			const getEntityScopeForUser = Effect.fn("EntitiesRepository.getEntityScopeForUser")(
				function* (input: { userId: UserId; entityId: EntityId }) {
					const [scope] = yield* listEntityScopes(
						and(eq(schema.entity.id, input.entityId), entityVisibleToUserClause(input.userId)),
					);
					return scope ?? null;
				},
			);
			const entityScopesByIds = Effect.fnUntraced(function* (
				entityIds: ReadonlyArray<EntityId>,
				visibility?: SQL,
			) {
				const scopes = yield* Effect.forEach(
					chunksOf([...new Set(entityIds)], STATEMENT_CHUNK_SIZE),
					(ids) => listEntityScopes(and(inArray(schema.entity.id, ids), visibility)),
				);
				return new Map(scopes.flat().map((scope) => [scope.entityId, scope]));
			});

			const getEntityScopesForUser = Effect.fn("EntitiesRepository.getEntityScopesForUser")(
				(entityIds: ReadonlyArray<EntityId>, userId: UserId) =>
					entityScopesByIds(entityIds, entityVisibleToUserClause(userId)),
			);

			const getEntityScopes = Effect.fn("EntitiesRepository.getEntityScopes")(
				(entityIds: ReadonlyArray<EntityId>) => entityScopesByIds(entityIds),
			);

			const getEntityMergeScopeForUser = Effect.fn("EntitiesRepository.getEntityMergeScopeForUser")(
				function* (input: { userId: UserId; entityId: EntityId }) {
					const [row] = yield* session.run((db) =>
						db
							.select({
								entityId: schema.entity.id,
								entityUserId: schema.entity.userId,
								properties: schema.entity.properties,
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.entity)
							.where(
								and(eq(schema.entity.id, input.entityId), entityVisibleToUserClause(input.userId)),
							)
							.limit(1),
					);

					return row
						? {
								...row,
								entityId: EntityId.make(row.entityId),
								isBuiltin: row.entitySchemaPluginId === null,
								entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
								entityUserId: row.entityUserId ? UserId.make(row.entityUserId) : null,
							}
						: null;
				},
			);

			const getByIdForUser = Effect.fn("EntitiesRepository.getByIdForUser")(function* (input: {
				userId: UserId;
				entityId: EntityId;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.select(entitySelection)
						.from(schema.entity)
						.where(
							and(eq(schema.entity.id, input.entityId), entityVisibleToUserClause(input.userId)),
						)
						.limit(1),
				);

				return row ? toListedEntity(row) : null;
			});
			const getByIdsForUser = Effect.fn("EntitiesRepository.getByIdsForUser")(function* (input: {
				userId: UserId;
				entityIds: ReadonlyArray<EntityId>;
			}) {
				const rows = yield* Effect.forEach(
					chunksOf([...new Set(input.entityIds)].sort(), STATEMENT_CHUNK_SIZE),
					(ids) =>
						session.run((db) =>
							db
								.select(entitySelection)
								.from(schema.entity)
								.where(
									and(inArray(schema.entity.id, ids), entityVisibleToUserClause(input.userId)),
								),
						),
				).pipe(Effect.map((chunks) => chunks.flat()));
				return new Map(rows.map((row) => [EntityId.make(row.id), toListedEntity(row)]));
			});

			/** The user's visible entities among `entityIds` whose related data was never populated. */
			const findRelatedUnpopulatedForUser = Effect.fn(
				"EntitiesRepository.findRelatedUnpopulatedForUser",
			)(function* (input: { userId: UserId; entityIds: ReadonlyArray<EntityId> }) {
				const rows = yield* session.run((db) =>
					db
						.select({ ...entitySelection, userId: schema.entity.userId })
						.from(schema.entity)
						.where(
							and(
								inArray(schema.entity.id, [...new Set(input.entityIds)]),
								entityVisibleToUserClause(input.userId),
								isNull(schema.entity.relatedPopulatedAt),
							),
						),
				);
				return rows.map((row) => ({ owned: row.userId !== null, entity: toListedEntity(row) }));
			});

			const getClientPageEntityForUser = Effect.fn("EntitiesRepository.getClientPageEntityForUser")(
				function* (input: { userId: UserId; entityId: EntityId }) {
					const [row] = yield* session.run((db) =>
						db
							.select({
								entityId: schema.entity.id,
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.entity)
							.where(
								and(
									eq(schema.entity.id, input.entityId),
									entityVisibleToUserClause(input.userId),
									notHiddenFrom(input.userId),
								),
							)
							.limit(1),
					);
					return row
						? {
								...row,
								entityId: EntityId.make(row.entityId),
								entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
							}
						: null;
				},
			);

			const getById = Effect.fn("EntitiesRepository.getById")(function* (entityId: EntityId) {
				const [row] = yield* session.run((db) =>
					db
						.select(entitySelection)
						.from(schema.entity)
						.where(eq(schema.entity.id, entityId))
						.limit(1),
				);
				return row ? toListedEntity(row) : null;
			});

			const findGlobalEntityById = Effect.fn("EntitiesRepository.findGlobalEntityById")(function* (
				entityId: EntityId,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({
							id: schema.entity.id,
							entitySchemaSlug: schema.entity.entitySchemaSlug,
							entitySchemaPluginId: schema.entity.entitySchemaPluginId,
						})
						.from(schema.entity)
						.where(and(eq(schema.entity.id, entityId), isNull(schema.entity.userId)))
						.limit(1),
				);
				return row
					? {
							id: EntityId.make(row.id),
							entitySchemaPluginId: row.entitySchemaPluginId,
							entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
						}
					: null;
			});

			const lockGlobalEntityProvenanceScopes = Effect.fn(
				"EntitiesRepository.lockGlobalEntityProvenanceScopes",
			)(function* (inputs: ReadonlyArray<GlobalEntityProvenanceScopeInput>) {
				yield* lockSortedAdvisoryKeys(session, inputs.map(provenanceScopeKey), sql`hashtext(k)`);
			});

			const countGlobalEntitiesByProvenanceScopes = Effect.fn(
				"EntitiesRepository.countGlobalEntitiesByProvenanceScopes",
			)(function* (inputs: ReadonlyArray<GlobalEntityProvenanceScopeInput>) {
				const scopes = [
					...new Map(inputs.map((input) => [provenanceScopeKey(input), input])).values(),
				];
				const rows = yield* Effect.forEach(chunksOf(scopes, STATEMENT_CHUNK_SIZE), (chunk) =>
					session.run((db) =>
						db
							.select({
								count: count(),
								providerId: schema.entity.providerId,
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.entity)
							.where(and(isNull(schema.entity.userId), or(...chunk.map(provenanceScopeWhere))))
							.groupBy(
								schema.entity.providerId,
								schema.entity.entitySchemaSlug,
								schema.entity.entitySchemaPluginId,
							),
					),
				).pipe(Effect.map((chunks) => chunks.flat()));
				return new Map(
					rows.flatMap((row) =>
						row.providerId === null
							? []
							: [
									[
										provenanceScopeKey({
											entitySchemaPluginId: row.entitySchemaPluginId,
											providerId: SandboxProviderId.make(row.providerId),
											entitySchemaSlug: EntitySchemaSlug.make(row.entitySchemaSlug),
										}),
										row.count,
									] as const,
								],
					),
				);
			});

			const findSystemEntitySchemaByReference = (reference: EntitySchemaReference) =>
				definitions.findGlobalEntitySchema(reference).pipe(
					Effect.map((definition) => {
						return definition
							? {
									slug: definition.slug,
									propertiesSchema: definition.propertiesSchema,
									...(definition.pluginId == null ? {} : { pluginId: definition.pluginId }),
								}
							: null;
					}),
				);

			const insertMany = Effect.fn("EntitiesRepository.insertMany")(function* (
				inputs: ReadonlyArray<InsertEntityInput>,
			) {
				const values = inputs.map(entityValues);
				const rows = yield* Effect.forEach(chunksOf(values, INSERT_BATCH_ROWS), (chunk) =>
					session.run((db) =>
						insertRows(db, schema.entity, chunk)
							.onConflictDoNothing()
							.returning({
								id: schema.entity.id,
								createdAt: schema.entity.createdAt,
								updatedAt: schema.entity.updatedAt,
							}),
					),
				);
				const inserted = new Map(rows.flat().map((row) => [row.id, row]));
				return values.flatMap((value) => {
					const row = inserted.get(value.id);
					inserted.delete(value.id);
					return row ? [toListedEntity({ ...value, ...row })] : [];
				});
			});

			const reserveGlobalEntity = Effect.fn("EntitiesRepository.reserveGlobalEntity")(function* (
				input: InsertEntityInput & { readonly id: EntityId; readonly scope: "global" },
			) {
				yield* session.requireTransaction;
				const [inserted] = yield* insertMany([input]);
				if (inserted) {
					return { inserted: true, id: inserted.id };
				}
				const externalId = input.externalId;
				if (externalId == null) {
					return yield* new DbError({ message: "Global entity reservation conflicted" });
				}
				const [existing] = yield* session.run((db) =>
					db
						.select({ id: schema.entity.id })
						.from(schema.entity)
						.where(
							and(
								isNull(schema.entity.userId),
								eq(schema.entity.externalId, externalId),
								eq(schema.entity.entitySchemaSlug, input.entitySchemaSlug),
								input.providerId == null
									? isNull(schema.entity.providerId)
									: eq(schema.entity.providerId, input.providerId),
								pluginIdWhere(schema.entity.entitySchemaPluginId, input.entitySchemaPluginId),
							),
						)
						.limit(1),
				);
				return existing
					? { inserted: false, id: EntityId.make(existing.id) }
					: yield* new DbError({ message: "Global entity reservation returned no row" });
			});

			const replaceGlobalEntity = Effect.fn("EntitiesRepository.replaceGlobalEntity")(function* (
				input: { readonly id: EntityId; readonly properties: Record<string, unknown> } & Pick<
					typeof schema.entity.$inferInsert,
					| "name"
					| "createdAt"
					| "updatedAt"
					| "externalId"
					| "providerId"
					| "populatedAt"
					| "entitySchemaSlug"
					| "entitySchemaPluginId"
				>,
			) {
				yield* session.requireTransaction;
				const [row] = yield* session.run((db) =>
					db
						.update(schema.entity)
						.set(input)
						.where(and(eq(schema.entity.id, input.id), isNull(schema.entity.userId)))
						.returning({ contentGeneration: schema.entity.contentGeneration }),
				);
				return (
					row ?? (yield* new DbError({ message: "Global entity replacement returned no row" }))
				);
			});

			const hasUserCollectionNamed = Effect.fn("EntitiesRepository.hasUserCollectionNamed")(
				function* (input: { name: string; userId: UserId }) {
					const [row] = yield* session.run((db) =>
						db
							.select({ id: schema.entity.id })
							.from(schema.entity)
							.where(
								and(
									eq(schema.entity.name, input.name),
									eq(schema.entity.userId, input.userId),
									eq(schema.entity.entitySchemaSlug, "collection"),
									isNull(schema.entity.entitySchemaPluginId),
								),
							)
							.limit(1),
					);
					return row !== undefined;
				},
			);

			const updateEntity = Effect.fn("EntitiesRepository.updateEntity")(function* (
				transaction: WriteTransaction,
				input: UpdateEntityInput,
			) {
				yield* session.requireTransaction;
				const [current] = yield* session.run((db) =>
					db
						.select({
							name: schema.entity.name,
							properties: schema.entity.properties,
							entitySchemaSlug: schema.entity.entitySchemaSlug,
							entitySchemaPluginId: schema.entity.entitySchemaPluginId,
						})
						.from(schema.entity)
						.where(eq(schema.entity.id, input.entityId))
						.limit(1)
						.for("update"),
				);
				if (!current) {
					return yield* new DbError({ message: "Entity update returned no row" });
				}
				const contentChanged =
					current.name !== input.name || !jsonValueEquals(current.properties, input.properties);
				const changedProperties = [
					...new Set([...Object.keys(current.properties), ...Object.keys(input.properties)]),
				].filter(
					(key) =>
						Object.hasOwn(current.properties, key) !== Object.hasOwn(input.properties, key) ||
						!jsonValueEquals(current.properties[key], input.properties[key]),
				);
				const [updated] = yield* session.run((db) =>
					db
						.update(schema.entity)
						.set({
							name: input.name,
							properties: input.properties,
							...(contentChanged
								? { contentGeneration: sql`${schema.entity.contentGeneration} + 1` }
								: {}),
							checkAfter: sql`greatest(${schema.entity.checkAfter}, ${retainedCheckAfter})`,
							populatedAt: input.preservePopulatedAt
								? sql`coalesce(${schema.entity.populatedAt}, ${input.populatedAt?.toISOString() ?? null}::timestamptz)`
								: sql`case when ${schema.entity.providerId} is not null and ${input.populatedAt?.toISOString() ?? null}::timestamptz is not null then greatest(${schema.entity.populatedAt}, ${input.populatedAt?.toISOString() ?? null}::timestamptz) else ${input.populatedAt?.toISOString() ?? null}::timestamptz end`,
						})
						.where(eq(schema.entity.id, input.entityId))
						.returning(entitySelection),
				);

				if (!updated) {
					return yield* new DbError({ message: "Entity update returned no row" });
				}
				yield* folds.entityChanged(transaction, {
					id: input.entityId,
					properties: changedProperties,
					entitySchemaSlug: current.entitySchemaSlug,
					entitySchemaPluginId: current.entitySchemaPluginId,
				});

				return toListedEntity(updated);
			});

			const stampRelatedPopulated = Effect.fn("EntitiesRepository.stampRelatedPopulated")(
				function* (entityId: EntityId, relatedPopulatedAt: Date) {
					yield* session.requireTransaction;
					yield* session.run((db) =>
						db
							.update(schema.entity)
							.set({
								relatedPopulatedAt: sql`greatest(${schema.entity.relatedPopulatedAt}, ${relatedPopulatedAt.toISOString()}::timestamptz)`,
							})
							.where(eq(schema.entity.id, entityId)),
					);
				},
			);
			const invalidateRelatedPopulated = Effect.fn("EntitiesRepository.invalidateRelatedPopulated")(
				function* (entityId: EntityId, startedAt: Date, generation: string) {
					yield* session.requireTransaction;
					yield* session.run((db) =>
						db
							.update(schema.entity)
							.set({
								relatedPopulatedAt: null,
								relatedPopulationStartedAt: startedAt,
								relatedPopulationGeneration: generation,
							})
							.where(
								and(
									eq(schema.entity.id, entityId),
									or(
										isNull(schema.entity.relatedPopulatedAt),
										sql`${schema.entity.relatedPopulatedAt} <= ${startedAt.toISOString()}::timestamptz`,
									),
									or(
										isNull(schema.entity.relatedPopulationStartedAt),
										sql`${schema.entity.relatedPopulationStartedAt} <= ${startedAt.toISOString()}::timestamptz`,
									),
								),
							),
					);
				},
			);
			const holdsRelatedPopulationGeneration = Effect.fn(
				"EntitiesRepository.holdsRelatedPopulationGeneration",
			)(function* (entityId: EntityId, generation: string) {
				yield* session.requireTransaction;
				const [row] = yield* session.run((db) =>
					db
						.select({ generation: schema.entity.relatedPopulationGeneration })
						.from(schema.entity)
						.where(eq(schema.entity.id, entityId))
						.for("update"),
				);
				return row?.generation === generation;
			});

			const deleteByIds = Effect.fn("EntitiesRepository.deleteByIds")(function* (
				transaction: WriteTransaction,
				ids: readonly [EntityId, ...EntityId[]],
			) {
				const deleted = sql`array[${sql.join(
					ids.map((id) => sql`${id}`),
					sql`, `,
				)}]::text[]`;
				yield* session.run((db) =>
					db
						.select({ id: schema.entity.id })
						.from(schema.entity)
						.where(
							sql`exists (select 1 from ${schema.relationship} member where member.target_entity_id = ${schema.entity.id} and member.source_entity_id = any(${deleted}) and ${sql.raw(kernelMembership("member"))})`,
						)
						.orderBy(sql`${schema.entity.id} collate "C"`)
						.for("no key update"),
				);
				yield* folds.markRelationshipSources(
					transaction,
					yield* session.run((db) =>
						db
							.selectDistinct({
								userId: schema.relationship.userId,
								sourceEntityId: schema.relationship.sourceEntityId,
							})
							.from(schema.relationship)
							.where(
								sql`${schema.relationship.targetEntityId} = any(${deleted}) and ${schema.relationship.sourceEntityId} <> all(${deleted})`,
							),
					),
				);
				const rows = yield* Effect.forEach(chunksOf(ids, STATEMENT_CHUNK_SIZE), (chunk) =>
					session.run((db) =>
						db
							.delete(schema.entity)
							.where(inArray(schema.entity.id, chunk))
							.returning({ id: schema.entity.id }),
					),
				);
				return rows.flat().length;
			});

			/** The IDs of every user's entities of one plugin schema, in ID order. */
			const listSchemaEntityIds = Effect.fn("EntitiesRepository.listSchemaEntityIds")(function* (
				target: RetiredEntitySchema,
			) {
				const rows = yield* session.run((db) =>
					db
						.select({ id: schema.entity.id })
						.from(schema.entity)
						.where(retiredEntitySchemaWhere(target))
						.orderBy(sql`${schema.entity.id} collate "C"`),
				);
				return rows.map(({ id }) => EntityId.make(id));
			});

			/** Rewrites one property of every user's entities of one plugin schema, answering how many. */
			const retireSchemaProperty = Effect.fn("EntitiesRepository.retireSchemaProperty")(function* (
				target: RetiredEntitySchema,
				retirement: PropertyRetirement,
			) {
				const rewritten = yield* retireProperty(
					session,
					{
						table: schema.entity,
						id: schema.entity.id,
						properties: schema.entity.properties,
						where: retiredEntitySchemaWhere(target),
					},
					retirement,
					(properties, where) =>
						session.run((db) =>
							db
								.update(schema.entity)
								.set({ properties })
								.where(where)
								.returning({ id: schema.entity.id }),
						),
				);
				return rewritten.length;
			});

			const lockMutationKeys = Effect.fn("EntitiesRepository.lockMutationKeys")(function* (
				keys: ReadonlyArray<string>,
			) {
				yield* lockSortedAdvisoryKeys(
					session,
					keys.map((key) => `entity-mutation:${key}`),
					sql`hashtextextended(k, 0)`,
				);
			});
			const getMutationEntity = Effect.fn("EntitiesRepository.getMutationEntity")(function* (
				entityId: EntityId,
				lock?: boolean,
			) {
				const [row] = yield* session.run((db) => {
					const query = db
						.select({ ...entitySelection, userId: schema.entity.userId })
						.from(schema.entity)
						.where(eq(schema.entity.id, entityId))
						.limit(1);
					return lock ? query.for("update") : query;
				});
				return row
					? {
							entity: toListedEntity(row),
							userId: row.userId === null ? null : UserId.make(row.userId),
						}
					: null;
			});
			const getMutationEntities = Effect.fn("EntitiesRepository.getMutationEntities")(function* (
				entityIds: ReadonlyArray<EntityId>,
				lock?: boolean,
			) {
				const rows = yield* Effect.forEach(
					chunksOf([...new Set(entityIds)].sort(), STATEMENT_CHUNK_SIZE),
					(ids) =>
						session.run((db) => {
							const query = db
								.select({ ...entitySelection, userId: schema.entity.userId })
								.from(schema.entity)
								.where(inArray(schema.entity.id, ids))
								.orderBy(sql`${schema.entity.id} collate "C"`);
							return lock ? query.for("update") : query;
						}),
				).pipe(Effect.map((chunks) => chunks.flat()));
				return new Map(
					rows.map(({ userId, ...row }) => [
						EntityId.make(row.id),
						{ entity: toListedEntity(row), userId: userId === null ? null : UserId.make(userId) },
					]),
				);
			});

			return {
				getById,
				insertMany,
				deleteByIds,
				updateEntity,
				getByIdForUser,
				getByIdsForUser,
				findImportMatch,
				getEntityScopes,
				lockMutationKeys,
				getMutationEntity,
				lockSchemaCatalog,
				listSchemaEntityIds,
				reserveGlobalEntity,
				replaceGlobalEntity,
				getMutationEntities,
				retireSchemaProperty,
				findPopulationTarget,
				findGlobalEntityById,
				stampRelatedPopulated,
				getEntityScopeForUser,
				hasUserCollectionNamed,
				findEntityByExternalId,
				getEntityScopesForUser,
				lockUserDataReferences,
				findEntitySchemaForUser,
				findEntitiesByExternalIds,
				listEntityReferencesByIds,
				listUserEntitiesForBackup,
				lockEntityReferencesByIds,
				invalidateRelatedPopulated,
				getClientPageEntityForUser,
				lockUserEntityEnsureScopes,
				getEntityMergeScopeForUser,
				lockProviderEntityMutations,
				findRelatedUnpopulatedForUser,
				findUserEntityWithoutProvenance,
				holdsRelatedPopulationGeneration,
				lockGlobalEntityProvenanceScopes,
				listGlobalEntitiesByIdsForBackup,
				findUserEntitiesWithoutProvenance,
				findSystemEntitySchemaByReference,
				countGlobalEntitiesByProvenanceScopes,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}

export const EntitiesRepositoryLive = EntitiesRepository.layer.pipe(
	Layer.provide(PluginRuntimeResolverLive),
	Layer.provide(DefinitionRepository.layer),
);
