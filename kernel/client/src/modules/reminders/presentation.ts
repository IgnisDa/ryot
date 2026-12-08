import type { ReminderReason } from "@ryot-io/contract/modules/reminders/schemas";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

import { formatDateTime } from "#/modules/ui/date-time";

const preparationFailed = kernelMessage("client.reminders.reason.preparation-failed");

export const reminderReasonMessages = {
	"formatter-failed": preparationFailed,
	"admission-missing": preparationFailed,
	"formatter-expired": preparationFailed,
	"preparation-failed": preparationFailed,
	cancelled: kernelMessage("client.reminders.state.cancelled"),
	"delivery-unknown": kernelMessage("client.reminders.delivery.unknown"),
	"channel-deleted": kernelMessage("client.reminders.reason.channel-deleted"),
	"server-disabled": kernelMessage("client.reminders.reason.server-disabled"),
	"channel-disabled": kernelMessage("client.reminders.reason.channel-disabled"),
	"source-cancelled": kernelMessage("client.reminders.reason.source-cancelled"),
	"provider-rejected": kernelMessage("client.reminders.reason.provider-rejected"),
	"no-enabled-channels": kernelMessage("client.reminders.reason.no-enabled-channels"),
	"subscription-disabled": kernelMessage("client.reminders.reason.subscription-disabled"),
} as const satisfies Record<ReminderReason, Message>;

export const formatReminderTime = (
	t: (message: Message) => Text,
	formatters: Formatters,
	schedule: {
		readonly date: null | string;
		readonly dueAt: null | string;
		readonly timezone: null | string;
	},
) => {
	let value: string = t(kernelMessage("client.reminders.not-available"));
	if (schedule.dueAt !== null) {
		value = formatDateTime(formatters, schedule.dueAt, schedule.timezone ?? "UTC");
	} else if (schedule.date !== null) {
		value = formatters
			.dateTime({ timeZone: "UTC", dateStyle: "medium" })
			.format(Date.parse(schedule.date));
	}
	return schedule.timezone === null
		? value
		: t(
				kernelMessage("client.reminders.schedule-with-zone", {
					value,
					timezone: schedule.timezone,
				}),
			);
};
