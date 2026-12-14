import {
	builtinSavedViewReference,
	type SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { ListedSavedView } from "@ryot-io/contract/modules/saved-views/schemas";
import { SavedViewId, type UserId } from "@ryot-io/contract/schema/brands";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { userSavedViewEffective } from "#schema/user-catalog";

type EffectiveSavedViewRow = typeof userSavedViewEffective.$inferSelect;

const matchesReference = (reference: SavedViewReference) => (row: EffectiveSavedViewRow) =>
	row.slug === reference.slug &&
	row.pluginId === (reference.kind === "plugin" ? reference.pluginId : null);

const toListedSavedView = (row: EffectiveSavedViewRow): ListedSavedView => ({
	slug: row.slug,
	name: row.name,
	icon: row.icon,
	isBuiltin: true,
	createdAt: null,
	updatedAt: null,
	renderer: row.renderer,
	settings: row.settings,
	isHidden: row.isHidden,
	sortOrder: row.sortOrder,
	arguments: row.arguments,
	id: SavedViewId.make(row.id),
	dataSources: row.dataSources,
	pluginInstallationId: row.pluginInstallationId,
	...(row.filter === null ? {} : { filter: row.filter }),
	...(row.sort === null ? {} : { sort: row.sort }),
	reference: builtinSavedViewReference(row.pluginId, row.slug),
});

export class SavedViewsRepository extends Context.Service<SavedViewsRepository>()(
	"@ryot-io/kernel-backend/modules/saved-views/repository/SavedViewsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const findByReference = Effect.fn("SavedViewsRepository.findByReference")(function* (
				userId: UserId,
				reference: SavedViewReference,
			) {
				const rows = yield* session.run((db) =>
					db.select().from(userSavedViewEffective).where(eq(userSavedViewEffective.userId, userId)),
				);
				const row = rows.find(matchesReference(reference));
				return row
					? Object.assign(toListedSavedView(row), {
							revision: row.revision,
							pluginId: row.pluginId,
							defaultSortOrder: row.defaultSortOrder,
							pluginInstallationId: row.pluginInstallationId,
						})
					: null;
			});

			return { findByReference };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
