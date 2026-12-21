import type { ProviderAsset } from "@ryot-io/contract/modules/assets/schemas";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { Array as Arr, Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { entity } from "#schema/tables/entities";
import { job } from "#schema/tables/jobs";
import {
	entityProviderAsset as assets,
	entityProviderAssetSync as sync,
} from "#schema/tables/provider-assets";

/**
 * Whether the entity's provider declares asset inputs for its schema in the active revision of the
 * plugin that owns both. The declared provider and schema pairs are read once, apart from the
 * entities, so no join order visits an entity once per script of its provider.
 */
const declared = sql`(entity.provider_id, entity.entity_schema_plugin_id, entity.entity_schema_slug) in (
	select provider.id, owner.id, inputs.slug
	from sandbox_provider provider
	join plugin owner on owner.id = provider.plugin_id and owner.status = 'active'
	join definition_provider_operation operation on operation.plugin_revision_id = owner.active_revision_id
		and operation.provider_slug = provider.slug and operation.operation = 'assets'
	join sandbox_script script on script.plugin_revision_id = operation.plugin_revision_id
		and script.slug = operation.script_slug and script.provider_id = provider.id
	cross join jsonb_object_keys(script.metadata -> 'assetInputs') as inputs(slug)
)`;

export class ProviderAssetRepository extends Context.Service<ProviderAssetRepository>()(
	"@ryot-io/kernel-backend/modules/entities/providers/asset-repository/ProviderAssetRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const declaredIds = (entityIds: readonly string[]) =>
				session.run((db) =>
					db.execute<{ id: string }>(
						sql`
						select entity.id from entity
						where ${declared} and entity.id = any(${sql.param(entityIds)}::text[])
					`,
						"objects",
					),
				);

			const registerBackfill = (entityIds: readonly string[]) =>
				session.run((db) =>
					db
						.execute(
							sql`
					insert into entity_provider_asset_sync (entity_id)
					select entity.id from entity
					where ${declared} and entity.populated_at is not null and entity.external_id is not null
						and entity.id = any(${sql.param(entityIds)}::text[])
					on conflict do nothing
				`,
						)
						.pipe(Effect.asVoid),
				);

			const pendingJobs = (kind: string) =>
				session
					.run((db) =>
						db
							.select({ total: count() })
							.from(job)
							.where(and(eq(job.kind, kind), inArray(job.status, ["queued", "running"]))),
					)
					.pipe(Effect.map(([row]) => row?.total ?? 0));

			const backfillTargets = (limit: number) =>
				session.run((db) =>
					db.execute<{ id: string; userId: null | string }>(
						sql`
						select entity.id, entity.user_id as "userId"
						from entity_provider_asset_sync sync
						join entity on entity.id = sync.entity_id
						where sync.request_id is null and ${declared}
						order by sync.entity_id limit ${limit} for update of entity skip locked
					`,
						"objects",
					),
				);

			const request = (entityId: string, requestId: string) =>
				session.run((db) =>
					db
						.insert(sync)
						.values({ entityId, requestId })
						.onConflictDoUpdate({ set: { requestId }, target: sync.entityId }),
				);

			const ownsRequest = Effect.fnUntraced(function* (entityId: string, requestId: string) {
				const [target] = yield* session.run((db) =>
					db.select({ id: entity.id }).from(entity).where(eq(entity.id, entityId)).for("key share"),
				);
				if (!target) {
					return false;
				}
				return yield* session.run((db) =>
					db
						.select({ entityId: sync.entityId })
						.from(sync)
						.where(
							and(
								eq(sync.entityId, entityId),
								eq(sync.requestId, requestId),
								sql`${sync.completedRequestId} is distinct from ${requestId}`,
							),
						)
						.for("update")
						.pipe(Effect.map((rows) => rows.length > 0)),
				);
			});

			const primarySources = (entityId: string) =>
				session
					.run((db) =>
						db
							.select({ sourceId: assets.sourceId })
							.from(assets)
							.where(
								and(
									eq(assets.entityId, entityId),
									eq(assets.published, true),
									eq(assets.isPrimary, true),
								),
							)
							.orderBy(asc(assets.position)),
					)
					.pipe(Effect.map((rows) => rows.map(({ sourceId }) => sourceId)));

			const clearUnpublished = (entityId: string) =>
				session.run((db) =>
					db.delete(assets).where(and(eq(assets.entityId, entityId), eq(assets.published, false))),
				);

			const clearPublished = (entityId: string) =>
				session.run((db) =>
					db.delete(assets).where(and(eq(assets.entityId, entityId), eq(assets.published, true))),
				);

			const hasPublished = (entityId: string) =>
				session.run((db) =>
					db
						.select({ entityId: assets.entityId })
						.from(assets)
						.where(and(eq(assets.entityId, entityId), eq(assets.published, true)))
						.limit(1)
						.pipe(Effect.map((rows) => rows.length > 0)),
				);

			const writePage = Effect.fnUntraced(function* (input: {
				readonly start: number;
				readonly entityId: string;
				readonly generation: string;
				readonly assets: readonly ProviderAsset[];
			}) {
				const values = input.assets.map((asset, index) => ({
					asset,
					published: false,
					purpose: asset.purpose,
					sourceId: asset.sourceId,
					entityId: input.entityId,
					generation: input.generation,
					position: input.start + index,
				}));
				for (const batch of Arr.chunksOf(values, 500)) {
					yield* session.run((db) => db.insert(assets).values(batch).onConflictDoNothing());
				}
			});

			const publish = Effect.fnUntraced(function* (
				entityId: string,
				generation: string,
				preferred: readonly string[],
			) {
				yield* clearPublished(entityId);
				yield* session.run((db) =>
					db.execute(sql`
					with ranked as (
						select source_id, row_number() over (order by priority, position) - 1 as position,
							row_number() over (partition by purpose order by priority, position) = 1 as is_primary
						from (
							select source_id, purpose, position,
								coalesce(array_position(array(select jsonb_array_elements_text(${JSON.stringify(preferred)}::jsonb)), source_id), 2147483647) as priority
							from entity_provider_asset
							where entity_id = ${entityId} and generation = ${generation}
						) as candidates
					)
					update entity_provider_asset asset
					set published = true, position = ranked.position, is_primary = ranked.is_primary
					from ranked
					where asset.entity_id = ${entityId} and asset.generation = ${generation}
						and asset.source_id = ranked.source_id
				`),
				);
				yield* session.run((db) =>
					db
						.update(sync)
						.set({ completedRequestId: generation })
						.where(and(eq(sync.entityId, entityId), eq(sync.requestId, generation))),
				);
			});

			return {
				publish,
				request,
				writePage,
				pendingJobs,
				declaredIds,
				ownsRequest,
				hasPublished,
				primarySources,
				backfillTargets,
				registerBackfill,
				clearUnpublished,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
