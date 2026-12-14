import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { HistoryRow } from "@ryot-io/contract/modules/applications/history";
import { type TimeZone, UTC } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { TimelineMarker } from "@ryot-io/plugin-ui-sdk";

import type { HistorySource } from "./service";

type HistoryDay = { readonly day: null | string; readonly rows: readonly HistoryRow[] };

const markers: Record<HistorySource, TimelineMarker> = {
	imported: { tone: "info" },
	personal: { tone: "muted" },
	recorded: { tone: "accent" },
	detached: { tone: "muted", emphasis: true },
	calculated: { emphasis: true, tone: "success" },
};

export const historyMarker = (source: HistorySource) => markers[source];

export const historyDay = (row: HistoryRow, timeZone: TimeZone) => {
	if (row.localDate !== undefined) {
		return row.localDate;
	}
	return row.occurredAt === null
		? null
		: localDateOf(row.occurredAt, row.dateOnly ? UTC : timeZone);
};

export const historyDays = (
	rows: readonly HistoryRow[],
	timeZone: TimeZone,
): readonly HistoryDay[] => {
	const days: { day: null | string; rows: HistoryRow[] }[] = [];
	for (const row of rows) {
		const day = historyDay(row, timeZone);
		const last = days.at(-1);
		if (last?.day === day) {
			last.rows.push(row);
		} else {
			days.push({ day, rows: [row] });
		}
	}
	return days;
};

export const formatHistoryDay = (formatters: Formatters, day: string) =>
	formatters.dateTime({ timeZone: UTC, dateStyle: "medium" }).format(Date.parse(day));

export const formatHistoryTime = (formatters: Formatters, row: HistoryRow) =>
	row.occurredAt === null || row.dateOnly
		? null
		: formatters.dateTime({ timeStyle: "short" }).format(Date.parse(row.occurredAt));

export const formatHistoryWhen = (formatters: Formatters, row: HistoryRow) => {
	if (row.localDate !== undefined && (row.dateOnly || row.occurredAt === null)) {
		return formatters
			.dateTime({ timeZone: UTC, dateStyle: "long" })
			.format(Date.parse(row.localDate));
	}
	if (row.occurredAt === null) {
		return null;
	}
	const options = row.dateOnly
		? ({ timeZone: UTC, dateStyle: "long" } as const)
		: ({ dateStyle: "long", timeStyle: "short" } as const);
	return formatters.dateTime(options).format(Date.parse(row.occurredAt));
};

export const historyTitle = (t: ReturnType<typeof useT>, row: HistoryRow) =>
	Text(
		row.details.find((detail) => detail.format === "note")?.value ??
			formatDisplayText(t, row.title),
	);

export const historyDetails = (row: HistoryRow) =>
	row.details.filter((detail) => detail.format !== "note");

export function historyValue(
	t: ReturnType<typeof useT>,
	formatters: Formatters,
	detail: HistoryRow["details"][number],
) {
	if (detail.format === "boolean") {
		return t(
			detail.value === "true"
				? kernelMessage("common.value.yes")
				: kernelMessage("common.value.no"),
		);
	}
	if (detail.format === "note") {
		return detail.value;
	}
	const number = Number(detail.value);
	if (!detail.format || !Number.isFinite(number)) {
		return detail.value;
	}
	if (detail.format === "percent") {
		return formatters.number({ style: "percent", maximumFractionDigits: 1 }).format(number / 100);
	}
	if (detail.format === "seconds") {
		return formatters
			.number({ style: "unit", maximumFractionDigits: 1, unit: number < 60 ? "second" : "minute" })
			.format(number < 60 ? number : number / 60);
	}
	return formatters.number({ maximumFractionDigits: 12 }).format(number);
}
