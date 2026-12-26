import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { ImportRunId, UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, exists, gt, gte, isNotNull, isNull, lt, lte, ne, not, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { usageConsent, usageDay, usageReport, user } from "#schema/tables/auth";
import { plugin } from "#schema/tables/core";
import { event } from "#schema/tables/events";
import { importIssue, importRun, integration } from "#schema/tables/imports";

import { dayMs, NEWCOMER_DAYS } from "./metrics";

const inFirstDays = (at: PgColumn) =>
	lt(at, sql`${user.bootstrapCompletedAt} + ${NEWCOMER_DAYS} * interval '1 day'`);

export const makeUsageRepository = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	return {
		forget: (id: string) => session.run((db) => db.delete(usageDay).where(eq(usageDay.userId, id))),
		prune: (day: number) =>
			session.run((db) => db.delete(usageDay).where(lte(usageDay.day, day - 90))),
		markMonth: (activeMonth: string) =>
			session.run((db) =>
				db.update(usageReport).set({ activeMonth }).where(eq(usageReport.singleton, true)),
			),
		choice: (id: string) =>
			session
				.run((db) =>
					db.select().from(usageConsent).where(eq(usageConsent.userId, id)).for("update"),
				)
				.pipe(Effect.map((rows) => rows[0])),
		choose: (choice: typeof usageConsent.$inferInsert) =>
			session.run((db) =>
				db
					.insert(usageConsent)
					.values(choice)
					.onConflictDoUpdate({ set: choice, target: usageConsent.userId }),
			),
		allowed: (id: string) =>
			session
				.run((db) =>
					db
						.select({ allowed: usageConsent.allowed })
						.from(usageConsent)
						.where(eq(usageConsent.userId, id)),
				)
				.pipe(Effect.map((rows) => rows[0]?.allowed === true)),
		/** The package of a plugin the server ships, or `undefined` for a person's own plugin. */
		shippedPackage: (id: string) =>
			session
				.run((db) =>
					db
						.select({ packageId: plugin.packageId })
						.from(plugin)
						.where(and(eq(plugin.id, id), isNull(plugin.ownerId))),
				)
				.pipe(Effect.map((rows) => rows[0]?.packageId)),
		/** Forgets agreements to share something else, or with someone else. A refusal stands. */
		reset: (destination: string | undefined) =>
			session.run((db) =>
				db
					.delete(usageConsent)
					.where(
						and(
							usageConsent.allowed,
							destination === undefined ? undefined : ne(usageConsent.destination, destination),
						),
					),
			),
		save: (row: typeof usageDay.$inferSelect) =>
			session.run((db) =>
				db
					.insert(usageDay)
					.values(row)
					.onConflictDoUpdate({
						target: [usageDay.userId, usageDay.day],
						set: { last: row.last, active: row.active, counts: row.counts },
					}),
			),
		claim: (day: number) =>
			session.run((db) =>
				db
					.insert(usageReport)
					.values({ day, singleton: true })
					.onConflictDoUpdate({
						set: { day },
						target: usageReport.singleton,
						setWhere: lt(usageReport.day, day),
					})
					.returning(),
			),
		tally: (id: string, day: number) =>
			session
				.run((db) =>
					db
						.select()
						.from(usageDay)
						.where(and(eq(usageDay.userId, id), eq(usageDay.day, day))),
				)
				.pipe(
					Effect.map(
						(rows): typeof usageDay.$inferSelect =>
							rows[0] ?? { day, userId: id, last: null, counts: {}, active: false },
					),
				),
		/** Forgets what was counted through `day`, keeping only the days someone opened the app. */
		clear: Effect.fnUntraced(function* (day: number) {
			yield* session.run((db) =>
				db.delete(usageDay).where(and(lte(usageDay.day, day), eq(usageDay.active, false))),
			);
			yield* session.run((db) =>
				db
					.update(usageDay)
					.set({ counts: {}, last: null })
					.where(and(lte(usageDay.day, day), sql`${usageDay.counts} <> '{}'::jsonb`)),
			);
		}),
		rows: (day: number) =>
			session.run((db) =>
				db
					.select({
						day: usageDay.day,
						active: usageDay.active,
						userId: usageDay.userId,
						counts: usageDay.counts,
						country: usageConsent.country,
					})
					.from(usageDay)
					.innerJoin(usageConsent, eq(usageConsent.userId, usageDay.userId))
					.innerJoin(user, eq(user.id, usageDay.userId))
					.where(and(isNull(user.retiringAt), lte(usageDay.day, day))),
			),
		run: (userId: UserId, runId: ImportRunId) =>
			session
				.run((db) =>
					db
						.select({
							source: importRun.source,
							status: importRun.status,
							failure: importRun.failureReason,
							upgrade: isNotNull(importRun.admissionKey).mapWith(Boolean),
							integration: isNotNull(importRun.integrationId).mapWith(Boolean),
							issues: exists(
								db.select().from(importIssue).where(eq(importIssue.runId, importRun.id)),
							).mapWith(Boolean),
						})
						.from(importRun)
						.where(and(eq(importRun.id, runId), eq(importRun.userId, userId))),
				)
				.pipe(Effect.map((rows) => rows[0])),
		/** Whether the account has logged something itself, or has come back on a later day. */
		settledIn: Effect.fnUntraced(function* (id: string, now: number) {
			const [account] = yield* session.run((db) =>
				db
					.select({
						preferences: user.preferences,
						startedAt: user.bootstrapCompletedAt,
						logged: exists(
							db
								.select()
								.from(event)
								.where(
									and(
										eq(event.userId, user.id),
										gt(event.createdAt, user.bootstrapCompletedAt),
										not(
											exists(
												db
													.select()
													.from(importRun)
													.where(
														and(
															eq(importRun.userId, user.id),
															isNotNull(importRun.admissionKey),
															sql`coalesce(${importRun.finishedAt}, 'infinity') >= ${event.createdAt}`,
														),
													),
											),
										),
									),
								),
						).mapWith(Boolean),
					})
					.from(user)
					.where(eq(user.id, id)),
			);
			if (!account?.startedAt) {
				return false;
			}
			const { reportingTimeZone } = account.preferences;
			return (
				account.logged ||
				localDateOf(now, reportingTimeZone) > localDateOf(account.startedAt, reportingTimeZone)
			);
		}),
		/** What the accounts that finished their first days on `day` did in them. */
		newcomers: (day: number) => {
			const start = new Date((day - NEWCOMER_DAYS) * dayMs);
			return session.run((db) =>
				db
					.select({
						userId: user.id,
						connected: exists(
							db
								.select()
								.from(integration)
								.where(and(eq(integration.userId, user.id), inFirstDays(integration.createdAt))),
						).mapWith(Boolean),
						imported: exists(
							db
								.select()
								.from(importRun)
								.where(
									and(
										eq(importRun.userId, user.id),
										eq(importRun.status, "completed"),
										isNull(importRun.integrationId),
										inFirstDays(importRun.createdAt),
									),
								),
						).mapWith(Boolean),
						logged: exists(
							db
								.select()
								.from(event)
								.where(
									and(
										eq(event.userId, user.id),
										inFirstDays(event.createdAt),
										not(
											exists(
												db
													.select()
													.from(importRun)
													.where(
														and(
															eq(importRun.userId, user.id),
															lte(importRun.createdAt, event.createdAt),
															sql`coalesce(${importRun.finishedAt}, 'infinity') >= ${event.createdAt}`,
														),
													),
											),
										),
									),
								),
						).mapWith(Boolean),
					})
					.from(user)
					.innerJoin(usageConsent, eq(usageConsent.userId, user.id))
					.where(
						and(
							usageConsent.allowed,
							isNull(user.retiringAt),
							gte(user.bootstrapCompletedAt, start),
							lt(user.bootstrapCompletedAt, new Date(start.getTime() + dayMs)),
							// Accounts brought over from an older release started long before.
							lt(user.bootstrapCompletedAt, sql`${user.createdAt} + interval '1 day'`),
						),
					),
			);
		},
	};
});
