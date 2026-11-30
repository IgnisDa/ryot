import type { ProviderAsset } from "@ryot-app/contract/modules/assets/schemas";
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, primaryKey, snakeCase, text } from "drizzle-orm/pg-core";

import { entity } from "./entities";

export const entityProviderAsset = snakeCase.table(
	"entity_provider_asset",
	{
		purpose: text().notNull(),
		sourceId: text().notNull(),
		generation: text().notNull(),
		position: integer().notNull(),
		published: boolean().notNull(),
		isPrimary: boolean().notNull().default(false),
		asset: jsonb().$type<ProviderAsset>().notNull(),
		entityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.entityId, table.generation, table.sourceId] }),
		index("entity_provider_asset_position_idx")
			.on(table.entityId, table.position, table.sourceId)
			.where(sql`${table.published}`),
		index("entity_provider_asset_primary_idx")
			.on(table.entityId)
			.where(sql`${table.published} and ${table.isPrimary}`),
		index("entity_provider_asset_purpose_idx")
			.on(table.entityId, table.purpose, table.position, table.sourceId)
			.where(sql`${table.published}`),
	],
);

export const entityProviderAssetSync = snakeCase.table(
	"entity_provider_asset_sync",
	{
		requestId: text(),
		completedRequestId: text(),
		entityId: text()
			.primaryKey()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("entity_provider_asset_pending_idx")
			.on(table.entityId)
			.where(sql`${table.requestId} is null`),
	],
);
