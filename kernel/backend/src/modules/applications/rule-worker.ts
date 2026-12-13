import type { RuleRecord } from "@ryot-io/contract/modules/applications/rules";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DateTime, Effect } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { DatabaseSession } from "#platform/db/session";

import { questionReader } from "./question-reader";
import { ApplicationsRepository } from "./repository";
import { meetsRule } from "./rules";

export const checkDueRules = Effect.fn("checkDueRules")(function* () {
	const database = yield* DatabaseSession;
	const admission = yield* AccountAdmission.make;
	const repository = yield* ApplicationsRepository.make;
	const auth = yield* AuthRepository.make;
	const notifications = yield* NotificationAdmissions;
	const { runQuestionWithin } = questionReader(database, repository);
	const now = yield* DateTime.nowAsDate;
	for (const { id, userId } of yield* repository.dueRules(now)) {
		yield* database
			.transaction(
				Effect.gen(function* () {
					yield* admission.admitAccount(userId);
					yield* database.acquireUserWriteLock(userId);
					const [row] = yield* repository.rules(userId, id);
					if (row?.record.state !== "active" || Date.parse(row.record.dueAt) > now.getTime()) {
						return;
					}
					const preferences = yield* auth.getUserPreferences(userId);
					if (!preferences) {
						return;
					}
					const { record } = row;
					const result = yield* runQuestionWithin(
						{ id: userId, preferences },
						{ question: record.question },
					);
					let state: RuleRecord["state"] = "incomplete";
					let notificationId: null | string = null;
					if (result.complete) {
						if (!meetsRule(record, result.total)) {
							state = "missed";
						} else if (record.kind === "goal") {
							state = "met";
						} else {
							const channel = (yield* repository.ruleChannels(userId)).find(
								(c) => c.id === record.channelId,
							);
							if (channel && channel.updatedAt.getTime() === row.channelUpdatedAt?.getTime()) {
								const message =
									record.kind === "reminder"
										? kernelMessage("notification.rule-message", { message: record.message })
										: kernelMessage("notification.rule-result", {
												total: result.total,
												message: record.message,
											});
								const sent = yield* notifications.admitWithin({
									userId,
									sourceRunId: null,
									accountUserId: userId,
									channelId: channel.id,
									sourceSubmittedAt: null,
									request: { message, kind: "message" },
									sourceKey: "personal-rule:" + id + ":" + record.dueAt,
								});
								notificationId = sent.id;
								state = "queued";
							}
						}
					}
					yield* repository.saveRule({
						id,
						userId,
						notificationId,
						record: {
							...record,
							state,
							checkedAt: now.toISOString(),
							revision: record.revision + 1,
							total: result.complete ? result.total : null,
						},
					});
					yield* publishDerivedDataUpdated(userId);
				}),
			)
			.pipe(Effect.catchCause((cause) => Effect.logWarning("Personal rule check failed", cause)));
	}
});
