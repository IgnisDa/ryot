import { calendarDaysBetween, localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { formatDateLabel, formatDaysAgo } from "@ryot-io/plugin-ui-sdk/datetime";
import { DateTime } from "effect";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const instant = (value: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(value));

export const formatDateTime = (formatters: Formatters, value: string, timeZone?: string) =>
	formatters
		.dateTime({ timeZone, timeStyle: "short", dateStyle: "medium" })
		.format(new Date(value));

export const formatRelativeTime = (
	formatters: Formatters,
	t: (message: Message) => Text,
	value: string,
	nowMs: number,
) => {
	const elapsed = nowMs - instant(value);
	const relative = formatters.relativeTime({ numeric: "auto" });
	if (elapsed < 45_000) {
		return t(kernelMessage("client.ui.run.just-now"));
	}
	if (elapsed < HOUR_MS) {
		return relative.format(-Math.round(elapsed / MINUTE_MS), "minute");
	}
	if (elapsed < DAY_MS) {
		return relative.format(-Math.round(elapsed / HOUR_MS), "hour");
	}
	const timeZone = deviceTimeZone();
	const days = calendarDaysBetween(localDateOf(value, timeZone), localDateOf(nowMs, timeZone));
	return days < 7 ? formatDaysAgo(formatters, days) : formatDateLabel(formatters, value);
};
