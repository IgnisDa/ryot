import { expect, test } from "bun:test";

import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";

import { groupWeeks } from "./weeks";

const prefs = {
	...defaultUserPreferences,
	weekStart: 1,
	reportingTimeZone: TimeZone.make("America/Los_Angeles"),
} as const;
const completion = {
	start: null,
	key: "e:one",
	title: "One",
	itemId: "one",
	href: "/e/one",
	dateOnly: true,
	role: "completion",
	occurredAt: "2026-11-01T00:00:00.000Z",
};
const session = {
	...completion,
	itemId: "two",
	href: "/e/two",
	role: "session",
	dateOnly: false,
	key: "e:session",
	start: "2026-11-02T01:00:00.000Z",
	occurredAt: "2026-11-02T10:00:00.000Z",
};
test("uses the local session start, preserves calendar dates and counts each item once", () => {
	expect(
		groupWeeks(
			[
				completion,
				{ ...completion, key: "e:next", occurredAt: "2026-11-02T00:00:00.000Z" },
				session,
				session,
			],
			prefs,
			1,
		),
	).toMatchObject({
		complete: true,
		matches: [
			{
				end: "2026-11-01",
				start: "2026-10-26",
				sessions: [{ href: "/e/two" }],
				completions: [{ href: "/e/one" }],
			},
		],
	});
	expect(
		groupWeeks([completion, session], { ...defaultUserPreferences, weekStart: 1 }, 1),
	).toMatchObject({ matches: [] });
});
test("reports unknown dates and never claims exact counts for truncated inputs", () => {
	expect(groupWeeks([{ ...completion, occurredAt: null }], prefs, 1)).toMatchObject({
		complete: false,
		unknownDates: true,
	});
	expect(
		groupWeeks([session, ...Array.from({ length: 31 }, () => completion)], prefs, 1),
	).toMatchObject({ complete: false, truncated: true });
	expect(
		groupWeeks(
			Array.from({ length: 10001 }, () => session),
			prefs,
			1,
		),
	).toMatchObject({ complete: false });
});
