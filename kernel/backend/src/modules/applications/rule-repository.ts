import { NotificationChannelId, UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, lte } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { notification, notificationChannel } from "#schema/tables/notifications";
import { personalRule } from "#schema/tables/trackers";

export const ruleRepository = (session: DatabaseSession["Service"]) => {
	const rules = Effect.fnUntraced(function* (userId: UserId, id?: string) {
		const rows = yield* session.run((db) =>
			db
				.select({
					record: personalRule.record,
					outcome: notification.outcome,
					channelUpdatedAt: personalRule.channelUpdatedAt,
				})
				.from(personalRule)
				.leftJoin(
					notification,
					and(eq(notification.id, personalRule.notificationId), eq(notification.userId, userId)),
				)
				.where(
					and(
						eq(personalRule.userId, userId),
						id === undefined ? undefined : eq(personalRule.id, id),
					),
				)
				.orderBy(personalRule.id),
		);
		return rows.map(({ record, outcome, channelUpdatedAt }) => ({
			channelUpdatedAt,
			record: { ...record, outcome: outcome ?? record.outcome },
		}));
	});
	const ruleChannels = Effect.fnUntraced(function* (userId: UserId) {
		const rows = yield* session.run((db) =>
			db
				.select({
					id: notificationChannel.id,
					updatedAt: notificationChannel.updatedAt,
					description: notificationChannel.description,
				})
				.from(notificationChannel)
				.where(
					and(eq(notificationChannel.userId, userId), eq(notificationChannel.isDisabled, false)),
				)
				.orderBy(notificationChannel.description),
		);
		return rows.map((row) => ({
			updatedAt: row.updatedAt,
			description: row.description,
			id: NotificationChannelId.make(row.id),
		}));
	});
	const dueRules = Effect.fnUntraced(function* (now: Date) {
		const rows = yield* session.run((db) =>
			db
				.select({ id: personalRule.id, userId: personalRule.userId })
				.from(personalRule)
				.where(lte(personalRule.nextCheck, now))
				.orderBy(personalRule.nextCheck)
				.limit(100),
		);
		return rows.map((row) => ({ id: row.id, userId: UserId.make(row.userId) }));
	});
	const saveRule = (row: typeof personalRule.$inferInsert) =>
		session.run((db) =>
			db
				.insert(personalRule)
				.values(row)
				.onConflictDoUpdate({
					target: [personalRule.userId, personalRule.id],
					set: {
						record: row.record,
						nextCheck: row.nextCheck ?? null,
						notificationId: row.notificationId ?? null,
						channelUpdatedAt: row.channelUpdatedAt ?? null,
					},
				}),
		);
	const removeRule = (userId: UserId, id: string) =>
		session.run((db) =>
			db.delete(personalRule).where(and(eq(personalRule.userId, userId), eq(personalRule.id, id))),
		);
	return { rules, dueRules, saveRule, removeRule, ruleChannels };
};
