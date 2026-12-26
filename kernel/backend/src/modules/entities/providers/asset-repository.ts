import type { ProviderAsset } from "@ryot-io/contract/modules/assets/schemas";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { providerDeclaresInputs } from "#modules/entities/provider-inputs";
import { insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import { entityEnrichmentRequest as request } from "#schema/tables/enrichment";
import { entity } from "#schema/tables/entities";
import { entityProviderAsset as assets } from "#schema/tables/provider-assets";

export type EntityAssetDetails = {
	readonly entityId: EntityId;
	readonly assets: undefined | readonly ProviderAsset[];
};

export class ProviderAssetRepository extends Context.Service<ProviderAssetRepository>()(
	"@ryot-io/kernel-backend/modules/entities/providers/asset-repository/ProviderAssetRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;

			/**
			 * Saves the images a details fetch returned, in the caller's transaction. They lead a set the
			 * provider can complete and replace any other; missing images leave the set alone. Newer
			 * details outdate the full set, which is fetched again when it is next asked for.
			 */
			const saveDetails = Effect.fn("ProviderAssetRepository.saveDetails")(function* (
				items: readonly EntityAssetDetails[],
			) {
				yield* session.requireTransaction;
				const ids = sql`${sql.param(items.map(({ entityId }) => entityId))}::text[]`;
				const stored = yield* session.run((db) =>
					db.execute<{ id: string; completable: boolean }>(
						sql`
						select ${entity.id}, ${providerDeclaresInputs(entity, "assets")} as completable
						from ${entity} where ${entity.id} = any(${ids})
						order by ${entity.id} collate "C" for no key update of ${entity}
					`,
						"objects",
					),
				);
				yield* session.run((db) =>
					db.execute(sql`
					update ${entity} set asset_generation = asset_generation + 1
					where ${entity.id} = any(${ids}) and (
						${entity.completeAssetGeneration} = ${entity.assetGeneration}
						or exists (select 1 from ${request} where ${request.entityId} = ${entity.id}
							and ${request.operation} = 'assets' and ${request.sourceGeneration} = ${entity.assetGeneration})
					)
				`),
				);
				const completable = new Map(stored.map((row) => [row.id, row.completable]));
				const replaced = items.filter(
					(item) => item.assets !== undefined && completable.has(item.entityId),
				);
				if (replaced.length === 0) {
					return;
				}
				const detail = sql`jsonb_to_recordset(${stableStringify(
					replaced.flatMap(({ entityId, assets: images = [] }) =>
						images.map((asset, position) => ({
							asset,
							position,
							entity_id: entityId,
							purpose: asset.purpose,
							source_id: asset.sourceId,
						})),
					),
				)}::jsonb) as detail(entity_id text, source_id text, purpose text, position int, asset jsonb)`;
				const exclusive = replaced.flatMap(({ entityId }) =>
					completable.get(entityId) ? [] : [entityId],
				);
				yield* session.run((db) =>
					db.execute(sql`
					delete from ${assets} where ${assets.published}
						and ${assets.entityId} = any(${sql.param(exclusive)}::text[])
						and not exists (select 1 from ${detail}
							where detail.entity_id = ${assets.entityId} and detail.source_id = ${assets.sourceId})
				`),
				);
				yield* session.run((db) =>
					db.execute(sql`
					insert into ${assets} (entity_id, source_id, purpose, position, asset, published)
					select distinct on (detail.entity_id, detail.source_id)
						detail.entity_id, detail.source_id, detail.purpose, detail.position, detail.asset, true
					from ${detail} order by detail.entity_id, detail.source_id, detail.position
					on conflict (entity_id, source_id, published)
						do update set purpose = excluded.purpose, asset = excluded.asset
				`),
				);
				yield* session.run((db) =>
					db.execute(sql`
					with ranked as (
						select held.entity_id, held.source_id,
							row_number() over (partition by held.entity_id order by detail.position, held.position, held.source_id) - 1 as position,
							row_number() over (partition by held.entity_id, held.purpose order by detail.position, held.position, held.source_id) = 1 as is_primary
						from ${assets} held
						left join (select entity_id, source_id, min(position) as position from ${detail} group by entity_id, source_id) detail
							on detail.entity_id = held.entity_id and detail.source_id = held.source_id
						where held.published and held.entity_id = any(${sql.param(replaced.map(({ entityId }) => entityId))}::text[])
					)
					update ${assets} set position = ranked.position, is_primary = ranked.is_primary
					from ranked
					where ${assets.published} and ${assets.entityId} = ranked.entity_id
						and ${assets.sourceId} = ranked.source_id
						and (${assets.position}, ${assets.isPrimary}) is distinct from (ranked.position, ranked.is_primary)
				`),
				);
			});

			const clearStaged = Effect.fn("ProviderAssetRepository.clearStaged")(function* (
				entityId: EntityId,
			) {
				yield* session.run((db) =>
					db.delete(assets).where(and(eq(assets.entityId, entityId), eq(assets.published, false))),
				);
			});

			const stage = Effect.fn("ProviderAssetRepository.stage")(function* (
				entityId: EntityId,
				start: number,
				page: readonly ProviderAsset[],
			) {
				if (page.length === 0) {
					return;
				}
				yield* session.run((db) =>
					insertRows(
						db,
						assets,
						page.map((asset, index) => ({
							asset,
							entityId,
							published: false,
							purpose: asset.purpose,
							position: start + index,
							sourceId: asset.sourceId,
						})),
					).onConflictDoNothing(),
				);
			});

			/** Replaces the held set with the staged one, keeping the order of the images already shown. */
			const publish = Effect.fn("ProviderAssetRepository.publish")(function* (
				entityId: EntityId,
				generation: number,
			) {
				yield* session.run((db) =>
					db.execute(sql`
					with ranked as (
						select staged.source_id,
							row_number() over (order by held.position, staged.position) - 1 as position,
							row_number() over (partition by staged.purpose order by held.position, staged.position) = 1 as is_primary
						from ${assets} staged
						left join ${assets} held on held.published
							and held.entity_id = staged.entity_id and held.source_id = staged.source_id
						where staged.entity_id = ${entityId} and not staged.published
					)
					update ${assets} set position = ranked.position, is_primary = ranked.is_primary
					from ranked
					where ${assets.entityId} = ${entityId} and not ${assets.published}
						and ${assets.sourceId} = ranked.source_id
				`),
				);
				yield* session.run((db) =>
					db.delete(assets).where(and(eq(assets.entityId, entityId), eq(assets.published, true))),
				);
				yield* session.run((db) =>
					db.update(assets).set({ published: true }).where(eq(assets.entityId, entityId)),
				);
				yield* session.run((db) =>
					db.execute(
						sql`update ${entity} set complete_asset_generation = ${generation} where ${entity.id} = ${entityId}`,
					),
				);
			});

			return { stage, publish, clearStaged, saveDetails };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
