import type { DbError } from "@ryot-io/contract/errors";
import {
	AutomationRuleMetadata,
	type AutomationRuleMetadata as AutomationRuleMetadataValue,
} from "@ryot-io/contract/modules/automations/schemas";
import {
	NotificationSubscriptionId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { pluginIdWhere } from "#platform/db/definition-owner";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

export type InsertNotificationSubscriptionInput = Pick<
	StoredNotificationSubscription,
	"userId" | "isActive" | "metadata" | "signalSchemaSlug" | "signalSchemaPluginId"
>;

export type StoredNotificationSubscription = {
	userId: UserId;
	createdAt: string;
	updatedAt: string;
	isActive: boolean;
	id: NotificationSubscriptionId;
	signalSchemaSlug: SignalSchemaSlug;
	signalSchemaPluginId: null | string;
	metadata: null | AutomationRuleMetadataValue;
};

type NotificationSubscriptionRow = typeof schema.notificationSubscription.$inferSelect;

const toStoredNotificationSubscription: (
	row: NotificationSubscriptionRow,
) => Effect.Effect<StoredNotificationSubscription, DbError> = Effect.fn(function* (
	row: NotificationSubscriptionRow,
) {
	const metadata =
		row.metadata === null
			? null
			: yield* decodeStoredSchema(
					row.metadata,
					AutomationRuleMetadata,
					`Invalid metadata for notification subscription ${row.id}`,
				);
	return {
		metadata,
		isActive: row.isActive,
		userId: UserId.make(row.userId),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		id: NotificationSubscriptionId.make(row.id),
		signalSchemaPluginId: row.signalSchemaPluginId,
		signalSchemaSlug: SignalSchemaSlug.make(row.signalSchemaSlug),
	};
});

const signalSchemaPluginWhere = (pluginId: null | string) =>
	pluginId === null
		? isNull(schema.notificationSubscription.signalSchemaPluginId)
		: eq(schema.notificationSubscription.signalSchemaPluginId, pluginId);

export class AutomationsRepository extends Context.Service<AutomationsRepository>()(
	"@ryot-io/kernel-backend/modules/automations/repository/AutomationsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const listNotificationSubscriptionsForBackup = Effect.fn(
				"AutomationsRepository.listNotificationSubscriptionsForBackup",
			)(function* (
				userId: UserId,
				page?: { readonly limit: number; readonly afterId?: string | undefined },
			) {
				const rows = yield* session.run((db) => {
					const query = db
						.select()
						.from(schema.notificationSubscription)
						.where(
							and(
								eq(schema.notificationSubscription.userId, userId),
								page?.afterId === undefined
									? undefined
									: gt(
											schema.notificationSubscription.id,
											NotificationSubscriptionId.make(page.afterId),
										),
							),
						)
						.orderBy(asc(schema.notificationSubscription.id));
					return page === undefined ? query : query.limit(page.limit);
				});
				return yield* Effect.forEach(rows, toStoredNotificationSubscription);
			});

			const listActiveNotificationSubscriptions = Effect.fn(
				"AutomationsRepository.listActiveNotificationSubscriptions",
			)(function* (input: {
				userId: UserId;
				signalSchemaSlug: SignalSchemaSlug;
				signalSchemaPluginId: null | string;
			}) {
				const rows = yield* session.run((db) =>
					db
						.select()
						.from(schema.notificationSubscription)
						.where(
							and(
								eq(schema.notificationSubscription.userId, input.userId),
								eq(schema.notificationSubscription.isActive, true),
								eq(schema.notificationSubscription.signalSchemaSlug, input.signalSchemaSlug),
								signalSchemaPluginWhere(input.signalSchemaPluginId),
							),
						)
						.orderBy(asc(schema.notificationSubscription.id)),
				);
				return yield* Effect.forEach(rows, toStoredNotificationSubscription);
			});

			const findNotificationSubscription = Effect.fn(
				"AutomationsRepository.findNotificationSubscription",
			)(function* (input: { userId: UserId; ruleId: NotificationSubscriptionId }) {
				const [row] = yield* session.run((db) =>
					db
						.select()
						.from(schema.notificationSubscription)
						.where(
							and(
								eq(schema.notificationSubscription.id, input.ruleId),
								eq(schema.notificationSubscription.userId, input.userId),
							),
						)
						.limit(1),
				);
				return row ? yield* toStoredNotificationSubscription(row) : null;
			});

			const insertNotificationSubscription = Effect.fn(
				"AutomationsRepository.insertNotificationSubscription",
			)(function* (input: InsertNotificationSubscriptionInput) {
				const [row] = yield* session.run((db) =>
					db
						.insert(schema.notificationSubscription)
						.values(input)
						.onConflictDoNothing()
						.returning({ id: schema.notificationSubscription.id }),
				);
				return row ? { id: NotificationSubscriptionId.make(row.id) } : null;
			});

			const setNotificationSubscriptionActive = Effect.fn(
				"AutomationsRepository.setNotificationSubscriptionActive",
			)(function* (input: {
				userId: UserId;
				isActive: boolean;
				ruleId: NotificationSubscriptionId;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.update(schema.notificationSubscription)
						.set({ isActive: input.isActive })
						.where(
							and(
								eq(schema.notificationSubscription.id, input.ruleId),
								eq(schema.notificationSubscription.userId, input.userId),
							),
						)
						.returning({ id: schema.notificationSubscription.id }),
				);
				return row ? { id: NotificationSubscriptionId.make(row.id) } : null;
			});

			const replaceNotificationSubscription = Effect.fn(
				"AutomationsRepository.replaceNotificationSubscription",
			)(function* (input: InsertNotificationSubscriptionInput) {
				const [row] = yield* session.run((db) =>
					db
						.update(schema.notificationSubscription)
						.set({
							isActive: input.isActive,
							metadata: input.metadata,
							signalSchemaPluginId: input.signalSchemaPluginId,
						})
						.where(
							and(
								eq(schema.notificationSubscription.userId, input.userId),
								eq(schema.notificationSubscription.signalSchemaSlug, input.signalSchemaSlug),
								pluginIdWhere(
									schema.notificationSubscription.signalSchemaPluginId,
									input.signalSchemaPluginId,
								),
							),
						)
						.returning({ id: schema.notificationSubscription.id }),
				);
				return row !== undefined;
			});

			const deleteNotificationSubscription = Effect.fn(
				"AutomationsRepository.deleteNotificationSubscription",
			)(function* (input: { userId: UserId; ruleId: NotificationSubscriptionId }) {
				const [row] = yield* session.run((db) =>
					db
						.delete(schema.notificationSubscription)
						.where(
							and(
								eq(schema.notificationSubscription.id, input.ruleId),
								eq(schema.notificationSubscription.userId, input.userId),
							),
						)
						.returning({ id: schema.notificationSubscription.id }),
				);
				return row ? { id: NotificationSubscriptionId.make(row.id) } : null;
			});

			/** Deletes every user's subscriptions to one plugin signal schema, answering how many. */
			const deleteSignalSchemaSubscriptions = Effect.fn(
				"AutomationsRepository.deleteSignalSchemaSubscriptions",
			)(function* (target: { readonly slug: string; readonly pluginId: string }) {
				const rows = yield* session.run((db) =>
					db
						.delete(schema.notificationSubscription)
						.where(
							and(
								eq(schema.notificationSubscription.signalSchemaPluginId, target.pluginId),
								eq(schema.notificationSubscription.signalSchemaSlug, target.slug),
							),
						)
						.returning({ id: schema.notificationSubscription.id }),
				);
				return rows.length;
			});

			return {
				findNotificationSubscription,
				insertNotificationSubscription,
				deleteNotificationSubscription,
				deleteSignalSchemaSubscriptions,
				replaceNotificationSubscription,
				setNotificationSubscriptionActive,
				listActiveNotificationSubscriptions,
				listNotificationSubscriptionsForBackup,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
