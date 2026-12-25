import { describe, expect, it } from "bun:test";

import { mediaActivityRowsView } from "./activity-timeline";

const flatRows = { isWatching: () => false, isCompletion: () => false };

const row = (key: string, occurredAt: string) => ({
	key,
	occurredAt,
	type: "review",
	dateKey: occurredAt.slice(0, 10),
});

describe("media activity rows view", () => {
	it("orders rows newest first and spans them fully when nothing was cut off", () => {
		const older = row("older", "2024-02-01T12:00:00.000Z");
		const newer = row("newer", "2024-02-03T12:00:00.000Z");

		expect(mediaActivityRowsView([older, newer], flatRows, false)).toEqual({
			timeline: { layout: "flat", rows: [newer, older] },
			span: { days: 3, bound: "full", latest: newer.dateKey, earliest: older.dateKey },
		});
	});

	it("spans from the earliest start and leaves undated activity out", () => {
		const finished = {
			...row("finished", "2024-02-03T12:00:00.000Z"),
			startedOn: "2024-01-30T12:00:00.000Z",
		};
		const undated = {
			...row("undated", "2020-05-10T12:00:00.000Z"),
			dateUnknown: true,
			dateKey: "date-unknown",
		};

		expect(mediaActivityRowsView([finished, undated], flatRows, false)?.span).toEqual({
			days: 5,
			bound: "full",
			latest: "2024-02-03",
			earliest: "2024-01-30",
		});
		expect(mediaActivityRowsView([undated], flatRows, false)?.span).toBeUndefined();
	});
});
