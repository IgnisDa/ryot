import {
	addCalendarDays,
	localDateOf,
	startOfLocalDay,
	type TimeZone,
} from "@ryot-io/plugin-kit/schema";

/** The local day an instant falls on, or the one `daysAgo` before it. */
export const localDayOf = (instant: string, timezone: TimeZone, daysAgo = 0) => {
	const localDate = addCalendarDays(localDateOf(instant, timezone), -daysAgo);
	return {
		localDate,
		startsAt: startOfLocalDay(localDate, timezone),
		endsAt: Date.parse(startOfLocalDay(addCalendarDays(localDate, 1), timezone)),
	};
};
