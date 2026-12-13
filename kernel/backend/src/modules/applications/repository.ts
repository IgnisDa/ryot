import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { application, applicationRevision } from "#schema/tables/applications";

import { historyRepository } from "./history-repository";
import { trackerRepository } from "./tracker-repository";

export class ApplicationsRepository extends Context.Service<ApplicationsRepository>()(
	"@ryot-io/kernel-backend/modules/applications/repository/ApplicationsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const defaultFor = Effect.fnUntraced(function* (userId: UserId) {
				const rows = yield* session.run((db) =>
					db
						.select({
							id: application.id,
							revision: application.revision,
							home: applicationRevision.home,
							selection: applicationRevision.selection,
							pagePreferences: application.pagePreferences,
							undoTracker: applicationRevision.undoTracker,
							previousHome: applicationRevision.previousHome,
							presentation: applicationRevision.presentation,
							pinnedActions: applicationRevision.pinnedActions,
							previousSelection: applicationRevision.previousSelection,
							previousPresentation: applicationRevision.previousPresentation,
							previousPinnedActions: applicationRevision.previousPinnedActions,
						})
						.from(application)
						.innerJoin(
							applicationRevision,
							and(
								eq(application.id, applicationRevision.applicationId),
								eq(application.revision, applicationRevision.revision),
							),
						)
						.where(and(eq(application.userId, userId), application.isDefault)),
				);
				return rows.at(0) ?? null;
			});
			const save = Effect.fnUntraced(function* (
				row: typeof application.$inferInsert &
					Pick<
						typeof applicationRevision.$inferInsert,
						| "home"
						| "selection"
						| "undoTracker"
						| "previousHome"
						| "presentation"
						| "pinnedActions"
						| "previousSelection"
						| "previousPresentation"
						| "previousPinnedActions"
					>,
			) {
				const {
					home,
					selection,
					undoTracker,
					previousHome,
					presentation,
					pinnedActions,
					previousSelection,
					previousPresentation,
					previousPinnedActions,
					...head
				} = row;
				const updated = yield* session.run((db) =>
					db
						.insert(application)
						.values(head)
						.onConflictDoUpdate({
							target: application.id,
							set: { revision: row.revision },
							setWhere: sql`${application.userId} = ${row.userId} AND ${application.revision} = ${row.revision - 1}`,
						})
						.returning({ id: application.id }),
				);
				if (!updated.length) {
					return yield* Effect.die(
						new Error("Application revision changed under the account write lock"),
					);
				}
				yield* session.run((db) =>
					db
						.insert(applicationRevision)
						.values({
							home,
							selection,
							undoTracker,
							previousHome,
							presentation,
							pinnedActions,
							previousSelection,
							previousPresentation,
							previousPinnedActions,
							applicationId: row.id,
							revision: row.revision,
						}),
				);
				return undefined;
			});
			const savePreferences = (
				userId: UserId,
				pagePreferences: typeof application.$inferSelect.pagePreferences,
			) =>
				session.run((db) =>
					db
						.update(application)
						.set({ pagePreferences })
						.where(and(eq(application.userId, userId), application.isDefault)),
				);
			return {
				save,
				defaultFor,
				savePreferences,
				...trackerRepository(session),
				...historyRepository(session),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
