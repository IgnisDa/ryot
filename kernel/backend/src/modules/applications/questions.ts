import { localDateOf, startOfCalendarUnit } from "@ryot-io/contract/modules/analytics/calendar";
import type {
	Question,
	QuestionResult,
	QuestionRun,
	QuestionSource,
} from "@ryot-io/contract/modules/applications/questions";
import type { TrackerAnswers } from "@ryot-io/contract/modules/applications/trackers";
import { resolveWeekStart, type UserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { DateTime, Option } from "effect";

export type QuestionFact = {
	key: string;
	title: string;
	itemId: string;
	at: null | string;
	answers: TrackerAnswers;
};

type Filter = NonNullable<Question["filter"]>;
const numeric = (op: Filter["op"], a: number, b: number) => {
	if (op === "atLeast") {
		return a >= b;
	}
	if (op === "atMost") {
		return a <= b;
	}
	return a === b;
};
const matches = (fact: QuestionFact, filter: Question["filter"]) => {
	if (!filter) {
		return true;
	}
	const answer = fact.answers[filter.field];
	if (typeof answer === "object" && "kind" in answer) {
		return (
			answer.kind === "ratings" && filter.op === "favorite" && answer.rows.some((r) => r.favorite)
		);
	}
	if (typeof answer === "number" && typeof filter.value === "number") {
		return numeric(filter.op, answer, filter.value);
	}
	return answer === filter.value || (Array.isArray(answer) && answer.includes(filter.value));
};
export const validQuestion = (sources: readonly QuestionSource[], q: Question) => {
	const primary = sources.find((s) => s.key === q.source);
	if (!primary) {
		return false;
	}
	const field = (id: string) => primary.fields.find((f) => f.id === id);
	if (q.location && field(q.location)?.kind !== "location") {
		return false;
	}
	if (q.measure && !["number", "rating"].includes(field(q.measure.field)?.kind ?? "")) {
		return false;
	}
	if (q.filter) {
		const { op, value } = q.filter;
		const f = field(q.filter.field);
		if (!f) {
			return false;
		}
		switch (f.kind) {
			case "text":
			case "date":
				if (op !== "equals" || typeof value !== "string") {
					return false;
				}
				break;
			case "links":
			case "photos":
			case "location":
				return false;
			case "rating":
			case "number":
				if (op === "favorite" || typeof value !== "number") {
					return false;
				}
				break;
			case "choice":
			case "multiple":
				if (op !== "equals" || !f.options.some((o) => o.id === value)) {
					return false;
				}
				break;
			case "ratings":
				if (op !== "favorite" || value !== true) {
					return false;
				}
				break;
			case "boolean":
				if (op !== "equals" || typeof value !== "boolean") {
					return false;
				}
				break;
		}
	}
	if (!q.related) {
		return q.group !== "trip";
	}
	const other = sources.find((s) => s.key === q.related?.source);
	if (!other) {
		return false;
	}
	if (q.group === "trip") {
		return other.fields.some((f) => f.kind === "links" && f.id === q.related?.field);
	}
	return !q.related.field && (q.group === "week" || q.group === "month");
};
type Group = { label: string; entries: QuestionFact[]; related: Map<string, QuestionFact> };
export const answerQuestion = (
	{ offset = 0, question: q }: typeof QuestionRun.Type,
	preferences: UserPreferences,
	primary: readonly QuestionFact[],
	related: readonly QuestionFact[],
	distinctSessions: boolean,
): QuestionResult => {
	const zone = preferences.reportingTimeZone;
	const empty = { zone, total: 0, rows: [], complete: false, nextOffset: null };
	if (primary.length > 10000 || related.length > 10000) {
		return empty;
	}
	const day = (r: QuestionFact) =>
		r.at && Option.isSome(DateTime.make(r.at)) ? localDateOf(r.at, zone) : null;
	const groups = new Map<string, Group>();
	const group = (key: string, label: string) => {
		let g = groups.get(key);
		if (!g) {
			g = { label, entries: [], related: new Map() };
			groups.set(key, g);
		}
		return g;
	};
	let complete = true;
	const period = (r: QuestionFact) => {
		const date = day(r);
		if (!date) {
			complete = false;
			return undefined;
		}
		const start =
			q.group === "week"
				? startOfCalendarUnit(date, "week", resolveWeekStart(preferences))
				: date.slice(0, 7);
		return group(start, start);
	};
	if (q.group === "trip" && q.related?.field) {
		const entries = new Map(primary.map((r) => [r.key, r]));
		for (const trip of related) {
			const answer = trip.answers[q.related.field];
			if (typeof answer !== "object" || !("kind" in answer) || answer.kind !== "links") {
				continue;
			}
			const g = group(trip.itemId, trip.title);
			for (const link of answer.entries) {
				const r = entries.get(link.key);
				if (r) {
					g.related.set(trip.key, trip);
					if (!g.entries.includes(r)) {
						g.entries.push(r);
					}
				}
			}
		}
	} else {
		for (const r of primary) {
			if (q.group === "item") {
				group(r.itemId, r.title).entries.push(r);
			} else if (q.group === "entry") {
				group(r.key, r.title).entries.push(r);
			} else {
				period(r)?.entries.push(r);
			}
		}
		for (const r of related) {
			period(r)?.related.set(distinctSessions ? r.itemId : r.key, r);
		}
	}
	const evidence = (r: QuestionFact, main: boolean) => {
		const loc = main && q.location ? r.answers[q.location] : undefined;
		const ratings = main && q.filter?.op === "favorite" ? r.answers[q.filter.field] : undefined;
		return {
			key: r.key,
			date: day(r),
			title: r.title,
			...(typeof loc === "object" && "kind" in loc && loc.kind === "location"
				? { location: loc }
				: {}),
			favorites:
				typeof ratings === "object" && "kind" in ratings && ratings.kind === "ratings"
					? ratings.rows.filter((v) => v.favorite).map((v) => v.name)
					: [],
		};
	};
	const rows: QuestionResult["rows"][number][] = [];
	let total = 0;
	for (const g of groups.values()) {
		const count = q.related && q.group !== "trip" ? g.related.size : g.entries.length;
		if (q.count && !numeric(q.count.op, count, q.count.value)) {
			continue;
		}
		const found = g.entries.filter((r) => matches(r, q.filter));
		if (!found.length) {
			continue;
		}
		total++;
		if (total <= offset || rows.length >= 30) {
			continue;
		}
		const values = found
			.map((r) => (q.measure ? r.answers[q.measure.field] : undefined))
			.filter((v) => typeof v === "number");
		const sum = values.reduce((a, b) => a + b, 0);
		if (!Number.isFinite(sum)) {
			return empty;
		}
		const value = values.length
			? sum / (q.measure?.aggregate === "average" ? values.length : 1)
			: null;
		const support = [
			...found.map((r) => evidence(r, true)),
			...Array.from(g.related.values(), (r) => evidence(r, false)),
		];
		if (support.length > 100) {
			complete = false;
		}
		rows.push({ count, value, label: g.label, evidence: support.slice(0, 100) });
	}
	return {
		zone,
		rows,
		total,
		complete,
		nextOffset: offset + rows.length < total ? offset + rows.length : null,
	};
};
