import type { UserId } from "@ryot-app/contract/schema/brands";
import { type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

const rows = (table: string, order: string, userId: SQL) =>
	sql`coalesce((select string_agg(r::text, ',' order by ${sql.raw(order)}) from ${sql.raw(table)} r where r.user_id = ${userId}), '')`;

/** Hashes the user's stored catalog inputs: installations, their resolved plugin state, and saved views. */
export const pluginCatalogVersion = (userId: SQL) =>
	sql`md5(concat_ws('|', ${sql.join(
		[
			rows("user_plugin", "r.installation_id", userId),
			rows("plugin_installation", "r.id", userId),
			rows("saved_view", "r.id", userId),
			rows("saved_view_override", "r.plugin_id nulls first, r.slug", userId),
		],
		sql`, `,
	)}))`;

export class PluginCatalogVersions extends Context.Service<PluginCatalogVersions>()(
	"@ryot-app/kernel-backend/modules/plugins/catalog/version/PluginCatalogVersions",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const forUser = Effect.fn("PluginCatalogVersions.forUser")(function* (userId: UserId) {
				const [row] = yield* database.run((db) =>
					db.execute<{ version: string }>(
						sql`select ${pluginCatalogVersion(sql`${userId}`)} as version`,
						"objects",
					),
				);
				if (row === undefined) {
					return yield* Effect.die("Plugin catalog version query returned no row");
				}
				return row.version;
			});
			return { forUser };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
