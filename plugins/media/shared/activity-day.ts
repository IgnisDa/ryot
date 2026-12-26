import { addCalendarDays, startOfLocalDay, type TimeZone } from "@ryot-io/plugin-kit/schema";

/** How activity known only by its day is written until something needs its place in that day. */
export const dayInstant = (day: string) => `${day}T00:00:00.000Z`;

const earliest = (instant: string, latest: string) =>
	new Date(Math.min(Date.parse(instant), Date.parse(latest))).toISOString();

/**
 * When a finish known only by its day happened: at the end of that day where the person lives, so it
 * comes after everything else they did then, and never after `latest`.
 */
export const finishInstant = (day: string, timeZone: TimeZone, latest: string) => {
	const nextDay = Date.parse(startOfLocalDay(addCalendarDays(day, 1), timeZone));
	return earliest(new Date(nextDay - 1).toISOString(), latest);
};

/** When something started on `day` started, never after `latest`. */
export const startInstant = (day: string, timeZone: TimeZone, latest: string) =>
	earliest(startOfLocalDay(day, timeZone), latest);

export const progressInstant = (day: string, latest: string) => earliest(dayInstant(day), latest);
