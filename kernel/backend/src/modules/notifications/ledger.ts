import type {
	NotificationChannelOutcome,
	NotificationOutcome,
	NotificationRequest,
} from "@ryot-io/contract/modules/notifications/delivery";
import type { NotificationType } from "@ryot-io/contract/modules/notifications/types";
import { type NotificationChannelId, UserId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

export const NOTIFICATION_BATCH_SIZE = 50;
export const NOTIFICATION_CHANNEL_LIMIT = 200;
export const NOTIFICATION_ATTEMPT_TIMEOUT_MS = 15_000;
export const NOTIFICATION_ABANDONED_AFTER_MS = 60_000;

export type NotificationAdmission = {
	readonly userId: UserId;
	readonly sourceKey: string;
	readonly accountUserId: UserId;
	readonly sourceRunId: null | string;
	readonly request: NotificationRequest;
	/** Null reaches every enabled channel. */
	readonly type: null | NotificationType;
	readonly sourceSubmittedAt: null | string;
	readonly channelId?: NotificationChannelId;
};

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
