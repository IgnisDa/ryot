import { describe, expect, it } from "bun:test";

import { testFormatters, testText } from "@ryot-io/kernel-messages/testing";
import { TimeZone } from "@ryot-io/plugin-kit/schema";

import {
	activityShares,
	activityStreak,
	activityWindow,
	largestRemainderPercents,
} from "./activity-model";

describe("activityWindow", () => {
	it("starts on the Monday 51 weeks before this week and spans local midnights", () => {
		// 2026-09-25 is a Friday.
		expect(
			activityWindow("2026-09-25", { weekStart: 1, timeZone: TimeZone.make("Asia/Kolkata") }),
		).toEqual({
			weekStart: 1,
			end: "2026-09-25",
			start: "2025-09-29",
			from: "2025-09-28T18:30:00.000Z",
			until: "2026-09-25T18:30:00.000Z",
		});
	});

	it("starts columns on the supplied week start", () => {
		const window = activityWindow("2026-09-25", { weekStart: 0, timeZone: TimeZone.make("UTC") });
		expect(window.start).toBe("2025-09-28");
		expect(window.weekStart).toBe(0);
	});

	it("follows daylight saving shifts for the bounds", () => {
		const window = activityWindow("2026-03-08", {
			weekStart: 1,
			timeZone: TimeZone.make("America/New_York"),
		});
		expect(window.from).toBe("2025-03-10T04:00:00.000Z");
		expect(window.until).toBe("2026-03-09T04:00:00.000Z");
	});
});

describe("activityStreak", () => {
	it("counts back from yesterday while today has no activity", () => {
		expect(activityStreak(new Set(["2026-09-23", "2026-09-24"]), "2026-09-25")).toBe(2);
	});
});

describe("largestRemainderPercents", () => {
	it("hands leftover points to the largest remainders so the total is 100", () => {
		expect(largestRemainderPercents([1, 1, 1])).toEqual([34, 33, 33]);
		expect(largestRemainderPercents([625, 250, 125])).toEqual([63, 25, 12]);
	});
});

const copy = { underOne: "<1%", other: testText("Everything else") };

describe("activityShares", () => {
	it("orders types by volume and folds the tail into everything else", () => {
		const rows = ["a", "b", "c", "d", "e", "f"].map((slug, index) => ({
			slug,
			events: (index + 1) * 10,
			label: testText(slug.toUpperCase()),
		}));
		expect(
			activityShares(rows, testFormatters, copy).map(({ key, value }) => [key, value]),
		).toEqual([
			["f", 60],
			["e", 50],
			["d", 40],
			["c", 30],
			["other", 30],
		]);
	});
});
