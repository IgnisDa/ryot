import { describe, expect, it } from "bun:test";

import { and, column, dateAdd, gte, literal, lt, table } from "@ryot-io/plugin-kit/ryotql";
import { calendarPeriod, TimeZone } from "@ryot-io/plugin-kit/schema";
import { expressionDateWindow } from "@ryot-io/ryotql-recipes/reporting-parameters";

import { consumptionPeriod } from "./consumption-recipes";

describe("consumption periods", () => {
	it.each(["Pacific/Kiritimati", "Etc/GMT+12"])(
		"prefilters occurrence time by a range covering local instants and nearby date-only evidence in %s",
		(zone) => {
			const period = calendarPeriod("2026-10-01", "2026-10-31", TimeZone.make(zone));
			const event = table("event", "source");
			const predicate = consumptionPeriod(
				event,
				expressionDateWindow(literal("2026-10-01"), literal("2026-11-01")),
			);
			expect(predicate.type === "and" ? predicate.predicates[1] : undefined).toEqual(
				and(
					gte(column(event, "occurredAt"), dateAdd(literal("2026-10-01"), -2, "day")),
					lt(column(event, "occurredAt"), dateAdd(literal("2026-11-01"), 2, "day")),
				),
			);
			expect(Date.parse(period.startAt)).toBeGreaterThanOrEqual(
				Date.parse("2026-09-30T00:00:00.000Z"),
			);
			expect(Date.parse(period.endAt)).toBeLessThanOrEqual(Date.parse("2026-11-02T00:00:00.000Z"));
		},
	);
});
