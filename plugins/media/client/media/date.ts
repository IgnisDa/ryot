import { type Formatters, localDay } from "@ryot-io/plugin-client-sdk/react";
import { isCalendarDate } from "@ryot-io/plugin-kit/messages";
import { calendarDaysBetween } from "@ryot-io/plugin-kit/schema";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";

export const formatLocalDateKey = (value: string) => localDay(Date.parse(value));

/** The calendar day of a date or of an instant in the user's time zone. */
export const calendarDateKey = (value: string) =>
	isCalendarDate(value) ? value : formatLocalDateKey(value);

export const calendarDayCount = (earliest: string, latest: string) =>
	Math.abs(calendarDaysBetween(earliest, latest)) + 1;

/** A partial provider date such as `1969` stays as written rather than reading as 1 January. */
export const mediaDateLabel = (formatters: Formatters, value: string) =>
	isCalendarDate(value) ? formatCalendarDate(formatters, "date", value) : value;

/** Whole years from `start` to `end`, both `YYYY-MM-DD`; `undefined` for any other input or when `end` precedes `start`. */
export const completedYearsBetween = (start: string, end: string) => {
	if (!isCalendarDate(start) || !isCalendarDate(end)) {
		return undefined;
	}
	const years = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
	const completed = end.slice(5) < start.slice(5) ? years - 1 : years;
	return completed < 0 ? undefined : completed;
};
