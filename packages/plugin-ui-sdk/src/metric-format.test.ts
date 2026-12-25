import { describe, expect, it } from "bun:test";

import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";

import {
	axisTicks,
	countUnit,
	durationUnit,
	formatClock,
	formatDuration,
	measureUnit,
	metricDelta,
	metricFormat,
	percentUnit,
} from "./metric-format";

const { formatMetric, formatAxisValue } = metricFormat(testKernelText, testFormatters);
const plural = (one: string, other: string) => countUnit((count) => (count === 1 ? one : other));

describe("formatMetric", () => {
	it("renders durations in their largest units", () => {
		const seconds = durationUnit("seconds");
		expect<string>(formatMetric(45, seconds)).toBe("45s");
		expect<string>(formatMetric(750, seconds)).toBe("12m 30s");
		expect<string>(formatMetric(720, seconds)).toBe("12m");
		expect<string>(formatMetric(89239, seconds)).toBe("24h 47m");
		expect<string>(formatMetric(-120, seconds)).toBe("-2m");
		expect<string>(formatMetric(490999.71, durationUnit("minutes"))).toBe("8,183h");
	});
});

describe("formatDuration", () => {
	it("rounds to the smallest unit without padding empty units", () => {
		expect(
			[0, 59, 60, 66, 61.5].map((minutes) =>
				formatDuration(testFormatters, minutes * 60, "minute"),
			),
		).toEqual(["0m", "59m", "1h", "1h 6m", "1h 2m"]);
		expect([0, 0.4, 61, 7500].map((seconds) => formatDuration(testFormatters, seconds))).toEqual([
			"0s",
			"0s",
			"1m 1s",
			"2h 5m",
		]);
	});
});

describe("formatClock", () => {
	it("pads minutes and seconds and adds hours from an hour on", () => {
		expect([0, 9.9, 59, 222, 3600, 3735, -5].map(formatClock)).toEqual([
			"0:00",
			"0:09",
			"0:59",
			"3:42",
			"1:00:00",
			"1:02:15",
			"0:00",
		]);
	});
});

describe("formatAxisValue", () => {
	it("abbreviates large numbers without count nouns and scales durations", () => {
		expect<string>(formatAxisValue(12500, plural("task", "tasks"))).toBe("12.5K");
		expect<string>(formatAxisValue(5400, durationUnit("seconds"))).toBe("1.5h");
		expect<string>(formatAxisValue(30, durationUnit("minutes"))).toBe("30m");
		expect<string>(formatAxisValue(20, durationUnit("seconds"))).toBe("20s");
		expect<string>(formatAxisValue(40, percentUnit)).toBe("40%");
	});
});

describe("axisTicks", () => {
	it("covers the data from zero with whole steps for counts", () => {
		expect(axisTicks(0, 1, plural("review", "reviews"), 5)).toEqual([0, 1]);
		expect(axisTicks(0, 3, plural("review", "reviews"), 4)).toEqual([0, 1, 2, 3]);
		expect(axisTicks(0, 347, plural("entry", "entries"), 4)).toEqual([0, 100, 200, 300, 400]);
		expect(axisTicks(0, 1, measureUnit("km"), 4)).toEqual([0, 0.25, 0.5, 0.75, 1]);
		expect(axisTicks(-5, 10, measureUnit("°C"), 3)).toEqual([-5, 0, 5, 10]);
		expect(axisTicks(78.3, 80.1, measureUnit("kg"), 4)).toEqual([78, 78.5, 79, 79.5, 80, 80.5]);
	});
});

describe("metricDelta", () => {
	it("compares with the previous value and separates new activity from unknown values", () => {
		expect(metricDelta(5, -10)).toEqual({ absolute: 15, percent: 150, kind: "change" });
		expect(metricDelta(0, 0)).toEqual({ percent: 0, absolute: 0, kind: "change" });
		expect(metricDelta(5, 0)).toEqual({ kind: "new", absolute: 5 });
		expect(metricDelta(null, 1)).toEqual({ kind: "unavailable" });
	});
});
