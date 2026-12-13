import { UserId } from "@ryot-io/contract/schema/brands";
import { and, asc, count, eq, lte, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { uploadIntent as table } from "#schema/tables/uploads";

export type UploadIntentRecord = { userId: UserId } & Omit<UploadIntentRow, "userId">;
type UploadIntentRow = typeof table.$inferSelect;

const toRecord = (row: UploadIntentRow): UploadIntentRecord => ({
	...row,
	userId: UserId.make(row.userId),
});

export class UploadIntentsRepository extends Context.Service<UploadIntentsRepository>()(
	"@ryot-io/kernel-backend/modules/assets/uploads/intents-repository/UploadIntentsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const selectOne = (where: ReturnType<typeof eq>) =>
				session
					.run((db) => db.select().from(table).where(where).limit(1))
					.pipe(
						Effect.map(([row]) => (row ? toRecord(row) : null)),
						Effect.orDie,
					);
			return {
				get: (id: string) => selectOne(eq(table.id, id)),
				getByToken: (token: string) => selectOne(eq(table.token, token)),
				insert: (record: typeof table.$inferInsert) =>
					session.run((db) => db.insert(table).values(record)).pipe(Effect.asVoid, Effect.orDie),
				remove: (id: string) =>
					session
						.run((db) => db.delete(table).where(eq(table.id, id)))
						.pipe(Effect.asVoid, Effect.orDie),
				setDerivativeKey: (id: string, derivativeKey: null | string) =>
					session
						.run((db) => db.update(table).set({ derivativeKey }).where(eq(table.id, id)))
						.pipe(Effect.asVoid, Effect.orDie),
				claim: (id: string, claimId: string, deadline: Date) =>
					session
						.run((db) =>
							db.update(table).set({ claimId, deadline, state: "claimed" }).where(eq(table.id, id)),
						)
						.pipe(Effect.asVoid, Effect.orDie),
				due: (now: Date, limit: number) =>
					session
						.run((db) =>
							db
								.select({ id: table.id })
								.from(table)
								.where(lte(table.deadline, now))
								.orderBy(asc(table.deadline))
								.limit(limit),
						)
						.pipe(
							Effect.map((rows) => rows.map(({ id }) => id)),
							Effect.orDie,
						),
				complete: (id: string, token: string, deadline: Date) =>
					session
						.run((db) =>
							db
								.update(table)
								.set({ token, deadline, state: "completed" })
								.where(and(eq(table.id, id), eq(table.state, "pending")))
								.returning({ id: table.id }),
						)
						.pipe(
							Effect.map((rows) => rows.length > 0),
							Effect.orDie,
						),
				reservationsForUser: (userId: UserId) =>
					session
						.run((db) =>
							db
								.select({
									count: count(),
									kind: table.kind,
									bytes: sql<number>`coalesce(sum(${table.size}), 0)`.mapWith(Number),
								})
								.from(table)
								.where(eq(table.userId, userId))
								.groupBy(table.kind),
						)
						.pipe(
							Effect.map((rows) => ({
								count: rows.reduce((total, row) => total + row.count, 0),
								bytes: (kind: UploadIntentRow["kind"]) =>
									rows.find((row) => row.kind === kind)?.bytes ?? 0,
							})),
							Effect.orDie,
						),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
