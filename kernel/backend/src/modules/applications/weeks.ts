import {
	addCalendarDays,
	localDateOf,
	startOfCalendarUnit,
} from "@ryot-io/contract/modules/analytics/calendar";
import { resolveWeekStart, type UserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { DateTime, Option, Schema } from "effect";

export const HistoryWeeks = strictStruct({
	session: Schema.NonEmptyString,
	completion: Schema.NonEmptyString,
	count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
});
type Fact = {
	key: string;
	role: string;
	title: string;
	dateOnly: boolean;
	start: null | string;
	itemId: null | string;
	occurredAt: null | string;
};
const evidence = (fact: Fact) => ({
	title: fact.title,
	href: "/history?key=" + encodeURIComponent(fact.key),
});
export const groupWeeks = (facts: readonly Fact[], preferences: UserPreferences, count: number) => {
	if (facts.length > 10000) {
		return { complete: false, reason: "Too many entries to determine exact counts" };
	}
	const weeks = new Map<string, { completions: Fact[]; sessions: Map<string, Fact> }>();
	let unknown = false;
	const zone = preferences.reportingTimeZone;
	const weekStart = resolveWeekStart(preferences);
	for (const fact of facts) {
		const session = fact.role === "session";
		const at = session ? fact.start : fact.occurredAt;
		if (!at || Option.isNone(DateTime.make(at))) {
			unknown = true;
			continue;
		}
		const date = localDateOf(!session && fact.dateOnly ? at.slice(0, 10) : at, zone);
		const start = startOfCalendarUnit(date, "week", weekStart);
		const week = weeks.get(start) ?? {
			completions: new Array<Fact>(),
			sessions: new Map<string, Fact>(),
		};
		if (session) {
			week.sessions.set(fact.itemId ?? fact.key, fact);
		} else {
			week.completions.push(fact);
		}
		weeks.set(start, week);
	}
	const matches = [];
	let truncated = false;
	for (const [start, week] of weeks) {
		if (week.sessions.size !== count || week.completions.length === 0) {
			continue;
		}
		if (matches.length >= 30) {
			truncated = true;
			break;
		}
		if (week.completions.length > 30) {
			truncated = true;
		}
		matches.push({
			start,
			end: addCalendarDays(start, 6),
			sessions: Array.from(week.sessions.values(), evidence),
			completions: week.completions.slice(0, 30).map(evidence),
		});
	}
	return {
		zone,
		matches,
		weekStart,
		truncated,
		unknownDates: unknown,
		complete: !unknown && !truncated,
	};
};
