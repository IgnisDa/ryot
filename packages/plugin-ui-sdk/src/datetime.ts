import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DateTime, Option } from "effect";

export const toDateTimeInput = (
	iso: string,
	timeZone: string | DateTime.TimeZone = DateTime.zoneMakeLocal(),
	precision: "minute" | "millisecond" = "minute",
) => {
	const zoned = DateTime.makeZoned(iso, { timeZone });
	if (Option.isNone(zoned)) {
		return iso;
	}
	const formatted = DateTime.formatIsoOffset(zoned.value);
	if (precision === "minute") {
		return formatted.slice(0, 16);
	}
	return formatted.slice(0, DateTime.toParts(zoned.value).millisecond === 0 ? 19 : 23);
};

export const resolveDateTimeInput = (
	value: string,
	original: null | string | undefined,
	occurrence?: string,
	timeZone: string | DateTime.TimeZone = DateTime.zoneMakeLocal(),
) => {
	const validFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value);
	const candidates = new Map<string, DateTime.Zoned>();
	for (const disambiguation of ["earlier", "later"] as const) {
		const candidate = validFormat
			? DateTime.makeZoned(value, { timeZone, disambiguation, adjustForTimeZone: true })
			: Option.none();
		if (
			Option.isSome(candidate) &&
			DateTime.formatIsoOffset(candidate.value).slice(0, value.length) === value
		) {
			candidates.set(DateTime.formatIso(candidate.value), candidate.value);
		}
	}
	const choices = [...candidates].map(([iso, candidate], index) => ({
		value: iso,
		offset: DateTime.zonedOffset(candidate),
		label: kernelMessage("ui.datetime.occurrence", {
			offset: DateTime.zonedOffsetIso(candidate),
			occurrence: index === 0 ? "first" : "second",
		}),
	}));
	const previous = original == null ? Option.none() : DateTime.makeZoned(original, { timeZone });
	const previousLocal = Option.isSome(previous)
		? DateTime.formatIsoOffset(previous.value).slice(0, value.length)
		: undefined;
	const previousOffset = Option.isSome(previous) ? DateTime.zonedOffset(previous.value) : undefined;
	let selected = choices.find((choice) => choice.value === occurrence);
	if (selected === undefined && choices.length === 1) {
		selected = choices[0];
	}
	if (selected === undefined && previousLocal?.slice(0, 10) === value.slice(0, 10)) {
		selected = choices.find((choice) => choice.offset === previousOffset);
	}
	let iso: null | string = selected?.value ?? null;
	if (
		selected !== undefined &&
		original != null &&
		previousLocal === value &&
		selected.offset === previousOffset
	) {
		iso = original;
	}
	let error: Message | undefined;
	if (selected === undefined) {
		if (!validFormat) {
			error = kernelMessage("ui.datetime.required");
		} else if (choices.length === 0) {
			error = kernelMessage("ui.datetime.nonexistent");
		} else {
			error = kernelMessage("ui.datetime.ambiguous");
		}
	}
	return { iso, error, choices, occurrence: selected?.value ?? "" };
};

const dateStyles = {
	year: { year: "numeric" },
	weekday: { weekday: "long" },
	dayMonth: { day: "numeric", month: "short" },
	time: { hour: "numeric", minute: "2-digit" },
	monthYear: { month: "long", year: "numeric" },
	date: { day: "numeric", month: "short", year: "numeric" },
	longDate: { month: "long", day: "numeric", year: "numeric" },
	weekdayDate: { month: "long", day: "numeric", weekday: "long" },
	fullDate: { month: "long", day: "numeric", year: "numeric", weekday: "long" },
	dateTime: { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" },
	longDateTime: {
		month: "long",
		day: "numeric",
		year: "numeric",
		hour: "numeric",
		minute: "2-digit",
	},
	weekdayDateTime: {
		day: "numeric",
		month: "short",
		hour: "numeric",
		weekday: "short",
		minute: "2-digit",
	},
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** A named date presentation, such as `date` (`Mar 12, 2026`) or `time` (`2:30 PM`). */
export type DateStyle = keyof typeof dateStyles;

/** The locale's formatter for `style` in `timeZone`, the device zone unless given. */
export const dateFormat = (
	formatters: Formatters,
	style: DateStyle,
	timeZone: string = deviceTimeZone(),
) => formatters.dateTime({ ...dateStyles[style], timeZone });

/** An instant in `style`; an unreadable value is shown as given. */
export const formatDate = (
	formatters: Formatters,
	style: DateStyle,
	value: number | string,
	timeZone?: string,
) => {
	const instant = typeof value === "string" ? Date.parse(value) : value;
	return Number.isNaN(instant)
		? String(value)
		: dateFormat(formatters, style, timeZone).format(instant);
};

/** A `YYYY-MM-DD` date in `style`. It carries no zone, so it formats in UTC to keep its day. */
export const formatCalendarDate = (formatters: Formatters, style: DateStyle, date: string) =>
	formatDate(formatters, style, date, "UTC");

const relativeDayUnits = [
	[365, "year"],
	[30, "month"],
	[7, "week"],
] as const;

/** Calendar days back in the largest whole unit, such as `yesterday` or `3 weeks ago`. */
export const formatDaysAgo = (formatters: Formatters, days: number) => {
	const [size, unit] = relativeDayUnits.find(([threshold]) => days >= threshold) ?? [1, "day"];
	return formatters
		.relativeTime({ numeric: "auto" })
		.format(-Math.floor(Math.max(0, days) / size), unit);
};
