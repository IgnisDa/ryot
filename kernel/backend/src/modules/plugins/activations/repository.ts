import { DbError } from "@ryot-io/contract/errors";
import { and, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

type PluginPendingActivation = typeof schema.pluginPendingActivation.$inferSelect;

export class PluginPendingActivationRepository extends Context.Service<PluginPendingActivationRepository>()(
	"@ryot-io/kernel-backend/modules/plugins/activations/repository/PluginPendingActivationRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;

			/** Records the plugin's pending activation, superseding its previous one with a new review revision. */
			const upsert = Effect.fn("PluginPendingActivationRepository.upsert")(function* (
				input: Pick<
					PluginPendingActivation,
					"source" | "review" | "pluginId" | "revisionId" | "ownerUserId" | "baseRevisionId"
				>,
			) {
				const [row] = yield* database.run((db) =>
					db
						.insert(schema.pluginPendingActivation)
						.values(input)
						.onConflictDoUpdate({
							target: schema.pluginPendingActivation.pluginId,
							set: {
								source: input.source,
								review: input.review,
								createdAt: sql`now()`,
								revisionId: input.revisionId,
								baseRevisionId: input.baseRevisionId,
								reviewRevision: sql`${schema.pluginPendingActivation.reviewRevision} + 1`,
							},
						})
						.returning(),
				);
				if (!row) {
					return yield* new DbError({
						message: "Pending plugin activation upsert returned no row",
					});
				}
				return row;
			});

			const find = Effect.fn("PluginPendingActivationRepository.find")(function* (input: {
				readonly id: string;
				readonly ownerUserId: string;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select()
						.from(schema.pluginPendingActivation)
						.where(
							and(
								eq(schema.pluginPendingActivation.id, input.id),
								eq(schema.pluginPendingActivation.ownerUserId, input.ownerUserId),
							),
						)
						.limit(1),
				);
				return row ?? null;
			});

			const deleteForPlugin = Effect.fn("PluginPendingActivationRepository.deleteForPlugin")(
				function* (pluginId: string) {
					yield* database.run((db) =>
						db
							.delete(schema.pluginPendingActivation)
							.where(eq(schema.pluginPendingActivation.pluginId, pluginId)),
					);
				},
			);

			return { find, upsert, deleteForPlugin };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
