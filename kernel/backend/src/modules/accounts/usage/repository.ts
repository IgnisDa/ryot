import { and, eq, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { usageConsent, usageDay, usageReport, user } from "#schema/tables/auth";

export class UsageRepository extends Context.Service<UsageRepository>()(
	"@ryot-io/kernel-backend/modules/accounts/usage/repository/UsageRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			return {
				forget: (id: string) =>
					session.run((db) => db.delete(usageDay).where(eq(usageDay.userId, id))),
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
				clear: (day: number) =>
					session.run((db) =>
						db
							.update(usageDay)
							.set({ counts: {} })
							.where(and(lte(usageDay.day, day), sql`${usageDay.counts} <> '{}'::jsonb`)),
					),
				choose: (choice: typeof usageConsent.$inferInsert) =>
					session.run((db) =>
						db
							.insert(usageConsent)
							.values(choice)
							.onConflictDoUpdate({ set: choice, target: usageConsent.userId }),
					),
				reset: (destination: string | undefined) =>
					session.run((db) =>
						db
							.delete(usageConsent)
							.where(
								destination === undefined ? undefined : ne(usageConsent.destination, destination),
							),
					),
				counts: (id: string, day: number) =>
					session
						.run((db) =>
							db
								.select()
								.from(usageDay)
								.where(and(eq(usageDay.userId, id), eq(usageDay.day, day))),
						)
						.pipe(Effect.map((rows) => rows[0]?.counts ?? {})),
				save: (row: typeof usageDay.$inferInsert) =>
					session.run((db) =>
						db
							.insert(usageDay)
							.values(row)
							.onConflictDoUpdate({
								set: { counts: row.counts },
								target: [usageDay.userId, usageDay.day],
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
				rows: (day: number) =>
					session.run((db) =>
						db
							.select({
								day: usageDay.day,
								userId: usageDay.userId,
								counts: usageDay.counts,
								country: usageConsent.country,
							})
							.from(usageDay)
							.innerJoin(usageConsent, eq(usageConsent.userId, usageDay.userId))
							.innerJoin(user, eq(user.id, usageDay.userId))
							.where(and(isNull(user.retiringAt), lte(usageDay.day, day))),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
