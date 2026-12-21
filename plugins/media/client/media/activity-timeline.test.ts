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
			span: { days: 3, bound: "full", latest: newer.occurredAt, earliest: older.occurredAt },
		});
	});
});
