import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { application, applicationDraft, applicationRevision } from "#schema/tables/applications";

import { historyRepository } from "./history-repository";
import { journalPhotos } from "./journal-photos";
import { trackerRepository } from "./tracker-repository";

export class ApplicationsRepository extends Context.Service<ApplicationsRepository>()(
	"@ryot-io/kernel-backend/modules/applications/repository/ApplicationsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const defaultFor = Effect.fnUntraced(function* (userId: UserId, id?: string) {
				const rows = yield* session.run((db) =>
					db
						.select({
							id: application.id,
							origin: application.origin,
							settings: application.settings,
							revision: application.revision,
							home: applicationRevision.home,
							author: applicationRevision.author,
							change: applicationRevision.change,
							selection: applicationRevision.selection,
							pagePreferences: application.pagePreferences,
							presentation: applicationRevision.presentation,
							pinnedActions: applicationRevision.pinnedActions,
							offeredDestinations: application.offeredDestinations,
						})
						.from(application)
						.innerJoin(
							applicationRevision,
							and(
								eq(application.id, applicationRevision.applicationId),
								eq(application.revision, applicationRevision.revision),
							),
						)
						.where(
							and(
								eq(application.userId, userId),
								id === undefined ? application.isDefault : eq(application.id, id),
							),
						),
				);
				return rows.at(0) ?? null;
			});
			const save = Effect.fnUntraced(function* (
				row: typeof application.$inferInsert &
					Pick<
						typeof applicationRevision.$inferInsert,
						"home" | "author" | "change" | "selection" | "presentation" | "pinnedActions"
					>,
			) {
				const { home, author, change, selection, presentation, pinnedActions, ...head } = row;
				const updated = yield* session.run((db) =>
					db
						.insert(application)
						.values(head)
						.onConflictDoUpdate({
							target: application.id,
							set: { origin: row.origin, revision: row.revision, settings: row.settings },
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
							author,
							change,
							selection,
							presentation,
							pinnedActions,
							applicationId: row.id,
							revision: row.revision,
						}),
				);
				return undefined;
			});
			const offerDestination = (userId: UserId, key: string) =>
				session.run((db) =>
					db
						.update(application)
						.set({
							offeredDestinations: sql`${application.offeredDestinations} || to_jsonb(${key}::text)`,
						})
						.where(and(eq(application.userId, userId), application.isDefault)),
				);
			const savePreferences = (
				id: string,
				userId: UserId,
				pagePreferences: typeof application.$inferSelect.pagePreferences,
			) =>
				session.run((db) =>
					db
						.update(application)
						.set({ pagePreferences })
						.where(and(eq(application.userId, userId), eq(application.id, id))),
				);
			const rememberDraft = (userId: UserId, actor: string, family: string, fingerprint: string) =>
				session.run((db) =>
					db
						.insert(applicationDraft)
						.values({ actor, userId, family, fingerprint })
						.onConflictDoUpdate({
							set: { fingerprint },
							target: [applicationDraft.userId, applicationDraft.actor, applicationDraft.family],
						}),
				);
			const matchesDraft = Effect.fnUntraced(function* (
				userId: UserId,
				actor: string,
				family: string,
				fingerprint: string,
			) {
				const [draft] = yield* session.run((db) =>
					db
						.select()
						.from(applicationDraft)
						.where(
							and(
								eq(applicationDraft.userId, userId),
								eq(applicationDraft.actor, actor),
								eq(applicationDraft.family, family),
							),
						)
						.for("update"),
				);
				return draft?.fingerprint === fingerprint;
			});
			const revisionAt = (applicationId: string, revision: number) =>
				session
					.run((db) =>
						db
							.select({
								home: applicationRevision.home,
								selection: applicationRevision.selection,
								presentation: applicationRevision.presentation,
								pinnedActions: applicationRevision.pinnedActions,
							})
							.from(applicationRevision)
							.where(
								and(
									eq(applicationRevision.applicationId, applicationId),
									eq(applicationRevision.revision, revision),
								),
							),
					)
					.pipe(Effect.map((rows) => rows.at(0) ?? null));
			return {
				save,
				defaultFor,
				revisionAt,
				matchesDraft,
				rememberDraft,
				savePreferences,
				offerDestination,
				removeApp: (userId: UserId, id: string) =>
					session.run((db) =>
						db
							.delete(application)
							.where(
								and(
									eq(application.userId, userId),
									eq(application.id, id),
									eq(application.isDefault, false),
								),
							),
					),
				listApps: (userId: UserId) =>
					session.run((db) =>
						db
							.select({
								id: application.id,
								origin: application.origin,
								revision: application.revision,
								settings: application.settings,
								isDefault: application.isDefault,
							})
							.from(application)
							.where(eq(application.userId, userId))
							.orderBy(application.id),
					),
				...trackerRepository(session),
				...journalPhotos(session),
				...historyRepository(session),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
