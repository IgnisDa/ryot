import type { NotificationOutcome } from "@ryot-io/contract/modules/notifications/delivery";
import { kernelNotificationType } from "@ryot-io/contract/modules/notifications/types";
import type { ReminderReason } from "@ryot-io/contract/modules/reminders/schemas";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Context, DateTime, Effect, Layer } from "effect";

import { EntitiesRepository } from "#modules/entities/repository";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { makeNotificationRunLedger } from "#modules/notifications/run-ledger";
import { PluginIngestionFence } from "#modules/plugins/packages/ingestion-fence";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { REMINDER_PAGE_LIMIT, RemindersRepository } from "./repository";

type ReminderRecord = NonNullable<
	Effect.Success<ReturnType<RemindersRepository["Service"]["findForUser"]>>
>;
const RECONCILE_DELAY_MS = 60_000;

export class ReminderWorker extends Context.Service<ReminderWorker>()(
	"@ryot-io/kernel-backend/modules/reminders/worker/ReminderWorker",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const repository = yield* RemindersRepository;
			const admission = yield* makeAccountAdmission;
			const entities = yield* EntitiesRepository;
			const fence = yield* PluginIngestionFence;
			const admissions = yield* NotificationAdmissions;
			const notifications = yield* makeNotificationRunLedger;
			const config = yield* AppConfig;
			const lockCandidate = Effect.fnUntraced(function* (captured: ReminderRecord) {
				const userId = UserId.make(captured.userId);
				yield* admission.admitAccount(userId);
				yield* fence.lockShared([userId]);
				yield* entities.lockUserDataReferences(
					[captured.entityId, captured.parentEntityId]
						.filter((id) => id !== null)
						.map((id) => EntityId.make(id)),
				);
				const current = yield* repository.lockForUser(userId, captured.id);
				return current?.revision === captured.revision && current.state === captured.state
					? current
					: null;
			});
			const settle = (
				row: ReminderRecord,
				now: Date,
				outcome: NotificationOutcome,
				reason: null | ReminderReason,
			) =>
				repository.update(row.id, {
					reason,
					outcome,
					settledAt: now,
					updatedAt: now,
					state: "settled",
					revision: row.revision + 1,
				});
			const admitDue = Effect.fn("ReminderWorker.admitDue")(function* (
				captured: ReminderRecord,
				now: Date,
			) {
				return yield* session.transaction(
					Effect.gen(function* () {
						const row = yield* lockCandidate(captured);
						if (
							row?.state !== "scheduled" ||
							row.dueAt === null ||
							row.dueAt > now ||
							row.entityId === null ||
							row.message === null ||
							row.entityTitle === null ||
							row.timezone === null
						) {
							return;
						}
						const userId = UserId.make(row.userId);
						const message = kernelMessage("notification.reminder-due", {
							message: row.message,
							timeZone: row.timezone,
							entityTitle: { entityId: row.entityId },
							dueAt: { date: row.dueAt, timeZone: row.timezone },
						});
						const admitted = yield* admissions.admitWithin({
							userId,
							sourceRunId: null,
							accountUserId: userId,
							sourceSubmittedAt: null,
							sourceKey: `reminder:${row.id}`,
							request: { message, kind: "message" },
							type: kernelNotificationType("reminder.due"),
						});
						yield* repository.update(row.id, {
							updatedAt: now,
							reconcileAt: now,
							processingAt: now,
							state: "processing",
							revision: row.revision + 1,
							notificationId: admitted.id,
						});
					}),
				);
			});
			const reconcile = Effect.fn("ReminderWorker.reconcile")(function* (
				captured: ReminderRecord,
				now: Date,
			) {
				return yield* session.transaction(
					Effect.gen(function* () {
						const row = yield* lockCandidate(captured);
						if (row?.state !== "processing" || row.notificationId === null) {
							return null;
						}
						yield* repository.update(row.id, {
							reconcileAt: DateTime.toDate(
								DateTime.addDuration(DateTime.makeUnsafe(now), RECONCILE_DELAY_MS),
							),
						});
						const notified = yield* notifications.settle(row.notificationId, now);
						if (notified.kind === "settled") {
							yield* settle(row, now, notified.outcome, notified.reason);
						}
						return null;
					}),
				);
			});
			const defer = (row: ReminderRecord, now: Date) =>
				session
					.transaction(
						Effect.gen(function* () {
							const current = yield* lockCandidate(row);
							if (current && (current.state === "scheduled" || current.state === "processing")) {
								yield* repository.update(row.id, {
									reconcileAt: DateTime.toDate(
										DateTime.addDuration(DateTime.makeUnsafe(now), RECONCILE_DELAY_MS),
									),
								});
							}
						}),
					)
					.pipe(
						Effect.catchCause((failure) => Effect.logWarning("Reminder deferral failed", failure)),
					);
			const run = Effect.fn("ReminderWorker.run")(function* () {
				if (config.scheduler.disableDispatchers) {
					return;
				}
				const now = yield* DateTime.nowAsDate;
				for (const processing of [false, true]) {
					let after: null | { id: string; reconcileAt: Date } = null;
					for (let page = 0; page < REMINDER_PAGE_LIMIT; page++) {
						const rows: ReadonlyArray<ReminderRecord> = yield* processing
							? repository.listProcessing(now, after)
							: repository.listDue(now, after);
						if (rows.length === 0) {
							break;
						}
						for (const row of rows) {
							yield* Effect.gen(function* () {
								if (processing) {
									yield* reconcile(row, now);
								} else {
									yield* admitDue(row, now);
								}
							}).pipe(
								Effect.catchCause((cause) =>
									Effect.logWarning("Reminder processing deferred", cause).pipe(
										Effect.annotateLogs({ reminderId: row.id }),
										Effect.andThen(defer(row, now)),
									),
								),
							);
						}
						const last = rows.at(-1);
						after = last?.reconcileAt ? { id: last.id, reconcileAt: last.reconcileAt } : null;
					}
				}
			});
			return { run };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
