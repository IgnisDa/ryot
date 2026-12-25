import { describe, expect, it } from "bun:test";

import { buildMetricRows } from "./measurement-metrics";
import type { MeasurementSummary } from "./measurement-recipes";

const summary: MeasurementSummary = {
	id: "custom",
	key: "custom",
	unit: "mg/dL",
	name: "Custom",
	readingCount: 5,
	latestValue: 74,
	firstAt: "2026-01-01T00:00:00.000Z",
	latestAt: "2026-01-05T00:00:00.000Z",
	pinnedAt: "2026-01-01T00:00:00.000Z",
};

const trendOf = (points: Parameters<typeof buildMetricRows>[1][number]["points"]) =>
	buildMetricRows(
		[summary],
		[{ points, metricId: summary.id, readingCount: points.length }],
	)[0]?.trend.map(({ value }) => value);

const days = (...entries: readonly (readonly [day: number, value: number])[]) =>
	entries.map(([day, value]) => ({ value, at: new Date(Date.UTC(2026, 0, day)).toISOString() }));

describe("measurement trends", () => {
	it("joins weekly readings and breaks after a pause long for that pace", () => {
		expect(trendOf(days([1, 70], [8, 74], [15, 72], [36, 76], [90, 80]))).toEqual([
			70,
			72,
			72,
			74,
			null,
			80,
		]);
	});

	it("rides over a missed week of daily readings but not a missed month", () => {
		const daily = days([1, 70], [2, 70], [3, 70], [11, 70]);
		expect(trendOf(daily)).toEqual([70, 70, 70, 70]);
		expect(trendOf([...daily, ...days([42, 70])])).toEqual([70, 70, 70, 70, null, 70]);
	});

	it("keeps a zero as a reading", () => {
		expect(trendOf(days([1, 0], [2, 3], [3, 0], [4, 6]))).toEqual([0, 1.5, 1, 3]);
	});

	it("keeps seven-point smoothing within long runs and sizes the next run independently", () => {
		const points = Array.from({ length: 45 }, (_, index) => [index + 1, index] as const);
		const trend = trendOf(days(...points, [90, 8], [91, 12]));
		expect(trend?.[6]).toBe(3);
		expect(trend?.[44]).toBe(41);
		expect(trend?.slice(45)).toEqual([null, 8, 10]);
	});
});
