import {
	type NotificationChannelOutcome,
	type NotificationOutcome,
	NotificationRequest,
} from "@ryot-io/contract/modules/notifications/delivery";
import { NotificationChannelId, UserId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

export const NOTIFICATION_BATCH_SIZE = 50;
export const NOTIFICATION_CHANNEL_LIMIT = 200;
export const NOTIFICATION_ATTEMPT_TIMEOUT_MS = 15_000;
export const NOTIFICATION_ABANDONED_AFTER_MS = 60_000;

const NotificationAdmission = Schema.Struct({
	userId: UserId,
	accountUserId: UserId,
	sourceKey: Schema.String,
	request: NotificationRequest,
	sourceRunId: Schema.NullOr(Schema.String),
	sourceSubmittedAt: Schema.NullOr(Schema.String),
	channelId: Schema.optionalKey(NotificationChannelId),
});
export type NotificationAdmission = typeof NotificationAdmission.Type;

export const NotificationDeliveryPayload = Schema.Struct({
	accountUserId: UserId,
	notificationId: Schema.String,
});
export type NotificationDeliveryPayload = typeof NotificationDeliveryPayload.Type;

export const summarizeNotification = (
	statuses: ReadonlyArray<NotificationChannelOutcome>,
): NotificationOutcome => {
	if (statuses.includes("unknown")) {
		return "unknown";
	}
	if (statuses.every((status) => status === "skipped")) {
		return "not-sent";
	}
	if (statuses.every((status) => status === "accepted")) {
		return "accepted";
	}
	if (statuses.includes("accepted")) {
		return "partial";
	}
	return "failed";
};
