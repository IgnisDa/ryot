import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { dieOnDbError } from "@ryot-io/contract/errors";
import type { PluginLocaleCatalogs } from "@ryot-io/contract/modules/plugins/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, inArray } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DatabaseSession } from "#platform/db/session";
import { MessageCatalogSource, MessageRegistry } from "#platform/messages";
import * as schema from "#schema/tables/combined";

const PluginMessageCatalogSourceLive = Layer.effect(
	MessageCatalogSource,
	Effect.gen(function* () {
		const database = yield* DatabaseSession;
		return {
			load: (namespaces: ReadonlyArray<string>, locale: string) =>
				database.run((db) =>
					db
						.select({ namespace: schema.plugin.id, catalog: schema.pluginRevisionCatalog.catalog })
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevisionCatalog,
							eq(schema.pluginRevisionCatalog.pluginRevisionId, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								eq(schema.plugin.status, "active"),
								inArray(schema.plugin.id, namespaces),
								eq(schema.pluginRevisionCatalog.locale, locale),
							),
						)
						.orderBy(schema.plugin.id),
				),
		};
	}),
);

export class PluginMessageCatalogs extends Context.Service<PluginMessageCatalogs>()(
	"@ryot-io/kernel-backend/modules/plugins/catalog/messages/PluginMessageCatalogs",
	{
		make: Effect.gen(function* () {
			const source = yield* MessageCatalogSource;
			const definitions = yield* DefinitionCatalog;
			const forUser = Effect.fn("PluginMessageCatalogs.forUser")(function* (
				userId: UserId,
				locale: string,
			) {
				const plugins = (yield* definitions.userPlugins(userId)).filter(
					(plugin) => plugin.isListed,
				);
				return {
					catalogs: yield* source.load(
						plugins.map((plugin) => plugin.pluginId),
						locale,
					),
				} satisfies PluginLocaleCatalogs;
			});
			return { forUser };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
		Layer.provide(PluginMessageCatalogSourceLive),
	);
}

/** The message catalogs of the plugins the requesting person has, for the APIs that serve them. */
export const currentUserPluginMessages = Effect.fnUntraced(function* (locale: string) {
	const user = yield* CurrentUser;
	const catalogs = yield* PluginMessageCatalogs;
	return yield* catalogs.forUser(user.id, locale).pipe(dieOnDbError);
});

export const PluginMessageRegistryLive = MessageRegistry.layer.pipe(
	Layer.provide(PluginMessageCatalogSourceLive),
);
