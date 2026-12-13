import { expect, test } from "bun:test";

import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";

import { answerQuestion, type QuestionFact } from "./questions";

const prefs = {
	...defaultUserPreferences,
	weekStart: 1,
	reportingTimeZone: TimeZone.make("America/Los_Angeles"),
} as const;
const entry: QuestionFact = {
	key: "t:1",
	title: "A",
	itemId: "1",
	at: "2026-11-02T01:00:00.000Z",
	answers: { amount: 5, repeat: true },
};
test("counts before filtering and evaluates the full input before paging", () => {
	const rest = Array.from({ length: 60 }, (_, i) => ({
		...entry,
		title: "B",
		itemId: "2",
		key: "t:x" + i,
		answers: { amount: i, repeat: i === 0 },
	}));
	const facts = [...rest, entry];
	const question = {
		source: "t:a",
		group: "item",
		count: { value: 1, op: "equals" },
		filter: { value: true, op: "equals", field: "repeat" },
	} as const;
	expect(answerQuestion({ question }, prefs, facts, [], false)).toMatchObject({
		total: 1,
		complete: true,
		rows: [{ count: 1, label: "A" }],
	});
	expect(
		answerQuestion(
			{ offset: 60, question: { source: "t:a", group: "entry" } },
			prefs,
			facts,
			[],
			false,
		),
	).toMatchObject({ total: 61, nextOffset: null, rows: [{ label: "A" }] });
	const measure = { unit: "m", field: "amount", aggregate: "average" } as const;
	expect(
		answerQuestion({ question: { measure, source: "t:a", group: "item" } }, prefs, facts, [], false)
			.rows[0]?.value,
	).toBe(29.5);
});
test("changes reporting weeks while preserving local days and distinct sessions", () => {
	const question = {
		source: "x",
		group: "week",
		related: { source: "y" },
		count: { value: 1, op: "equals" },
	} as const;
	const records = [{ ...entry, at: "2026-11-01" }];
	const sessions = [entry, { ...entry, key: "t:2" }];
	expect(answerQuestion({ question }, prefs, records, sessions, true)).toMatchObject({
		complete: true,
		rows: [{ count: 1, label: "2026-10-26" }],
	});
	expect(
		answerQuestion(
			{ question },
			{ ...prefs, reportingTimeZone: TimeZone.make("UTC") },
			records,
			sessions,
			true,
		),
	).toMatchObject({ rows: [], complete: true });
	expect(
		answerQuestion({ question }, prefs, records, [{ ...entry, at: null }], true),
	).toMatchObject({ rows: [], complete: false });
	expect(
		answerQuestion(
			{ question },
			prefs,
			Array.from({ length: 10001 }, () => entry),
			sessions,
			true,
		),
	).toMatchObject({ rows: [], complete: false });
});
