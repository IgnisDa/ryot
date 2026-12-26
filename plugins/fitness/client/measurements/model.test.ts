import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";
import { TimeZone } from "@ryot-io/plugin-kit/schema";

import { buildMetricRows, sortMetricRows } from "../../shared/measurement-metrics";
import type { MeasurementSummary } from "../../shared/measurement-recipes";
import { testFitnessText } from "../../tests/client/test-text";
import { measurementTrendModel } from "../analytics/reporting-model";
import {
	groupByMonth,
	groupReadings,
	measurementPeriod,
	selectPinnedMetrics,
	seriesWindow,
} from "./model";
import type { MeasurementLogEntry } from "./queries";

const now = Date.parse("2026-10-12T12:00:00.000Z");

const summary = (id: string, overrides: Partial<MeasurementSummary> = {}): MeasurementSummary => ({
	id,
	key: id,
	name: id,
	unit: "kg",
	firstAt: null,
	latestAt: null,
	pinnedAt: null,
	readingCount: 1,
	latestValue: null,
	...overrides,
});

const points = (values: readonly number[]) =>
	values.map((value, index) => ({
		value,
		at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
	}));

const reading = (
	id: string,
	metricId: string,
	value: number,
	occurredAt: string,
	comment: null | string = null,
): MeasurementLogEntry => ({
	id,
	comment,
	occurredAt,
	readings: [{ value, metricId, entryId: id, id: `${id}-reading` }],
});

describe("measurementPeriod and seriesWindow", () => {
	it("uses reporting days for fixed ranges and buckets by day", () => {
		expect(measurementPeriod("1M", now, TimeZone.make("UTC"))?.startAt).toBe(
			"2026-09-13T00:00:00.000Z",
		);
		expect(seriesWindow("1Y", now, [], TimeZone.make("UTC"))).toEqual({
			bucket: "day",
			endAt: "2026-10-13T00:00:00.000Z",
			startAt: "2025-10-13T00:00:00.000Z",
		});
	});

	it("starts All at the earliest reading and buckets by week", () => {
		const window = seriesWindow(
			"All",
			now,
			[
				summary("a", { firstAt: "2024-05-01T05:00:00.000Z" }),
				summary("b", { firstAt: "2023-02-01T05:00:00.000Z" }),
				summary("c"),
			],
			TimeZone.make("UTC"),
		);
		expect(window).toEqual({
			bucket: "week",
			endAt: new Date(now).toISOString(),
			startAt: "2023-02-01T05:00:00.000Z",
		});
	});

	it("keeps old observations in All by using coarser buckets", () => {
		const window = seriesWindow(
			"All",
			now,
			[summary("a", { firstAt: "2000-01-01T00:00:00.000Z" })],
			TimeZone.make("UTC"),
		);
		expect(window).toEqual({
			bucket: "month",
			endAt: new Date(now).toISOString(),
			startAt: "2000-01-01T00:00:00.000Z",
		});
	});
});

describe("buildMetricRows", () => {
	it("derives the trend change over the range and sorts out metrics without enough points", () => {
		const rows = buildMetricRows(
			[summary("weight"), summary("waist"), summary("hip")],
			[
				{ readingCount: 3, metricId: "weight", points: points([70, 72, 74]) },
				{ readingCount: 1, metricId: "waist", points: points([80]) },
			],
		);
		expect(rows.map(({ change }) => change)).toEqual([2, null, null]);
		expect(rows[0]?.relativeChange).toBeCloseTo(2 / 70);
		expect(rows[1]?.relativeChange).toBeNull();
	});

	it.each([
		["day", "2026-01-01T05:00:00.000Z", "2026-01-05T05:00:00.000Z"],
		["day", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
		["day", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"],
		["week", "2026-03-02T05:00:00.000Z", "2026-03-16T04:00:00.000Z"],
		["month", "2026-01-01T05:00:00.000Z", "2026-03-01T05:00:00.000Z"],
	] as const)(
		"matches Analytics for Home and All Measurements %s buckets",
		(bucket, first, last) => {
			const timeZone = TimeZone.make("America/New_York");
			const averages = [
				{ value: 70, at: first },
				{ at: last, value: 74 },
			];
			const rows = buildMetricRows(
				[summary("weight")],
				[{ readingCount: 2, points: averages, metricId: "weight" }],
			);
			const analytics = measurementTrendModel(
				testFitnessText,
				{
					period: null,
					grouping: bucket,
					metricId: "weight",
					points: averages.map((point) => Object.assign({}, point, { unit: "kg", readings: 1 })),
				},
				null,
				{ timeZone, weekStart: 1 },
				true,
			);
			expect(
				rows[0]?.trend.filter(({ value }) => value !== null).map(({ value }) => value),
			).toEqual(analytics.current.filter(({ value }) => value !== null).map(({ value }) => value));
		},
	);
});

describe("selectPinnedMetrics", () => {
	it("keeps pinned metrics in pin order, breaking ties by id, up to the pin limit", () => {
		const pinned = selectPinnedMetrics([
			summary("a", { pinnedAt: "2026-10-03T00:00:00.000Z" }),
			summary("b"),
			summary("c", { pinnedAt: "2026-10-01T00:00:00.000Z" }),
			summary("e", { pinnedAt: "2026-10-02T00:00:00.000Z" }),
			summary("d", { pinnedAt: "2026-10-02T00:00:00.000Z" }),
		]);
		expect(pinned.map(({ id }) => id)).toEqual(["c", "d", "e"]);
	});

	it("falls back to a lone metric while nothing is pinned", () => {
		const weight = summary("weight");
		expect(selectPinnedMetrics([weight])).toEqual([weight]);
		expect(selectPinnedMetrics([weight, summary("waist")])).toEqual([]);
	});
});

describe("sortMetricRows", () => {
	const rows = buildMetricRows(
		[
			summary("Weight", { latestAt: "2026-10-08T00:00:00.000Z" }),
			summary("Body fat", { latestAt: "2026-10-09T00:00:00.000Z" }),
			summary("Waist", { latestAt: null }),
		],
		[
			{ readingCount: 4, metricId: "Weight", points: points([100, 100, 100, 110]) },
			{ readingCount: 4, metricId: "Body fat", points: points([20, 20, 20, 21]) },
		],
	);

	it.each([
		["recent", ["Body fat", "Weight", "Waist"]],
		["az", ["Body fat", "Waist", "Weight"]],
		["changed", ["Weight", "Body fat", "Waist"]],
	] as const)("orders by %s", (sort, expected) => {
		expect(
			sortMetricRows(rows, sort, testFormatters.compareText).map(({ summary: { name } }) => name),
		).toEqual<unknown>(expected);
	});
});

describe("groupReadings", () => {
	const readings = [
		reading("r5", "weight", 73.6, "2026-10-08T04:38:00.000Z", "after run"),
		reading("r3", "weight", 73.1, "2026-09-30T05:00:00.000Z"),
		reading("r2", "weight", 73.1, "2026-09-02T05:00:00.000Z"),
	];

	it("keeps entry identity and diffs against each metric's previous entry", () => {
		const groups = groupReadings(readings);
		expect(groups.map(({ occurredAt }) => occurredAt)).toEqual([
			"2026-10-08T04:38:00.000Z",
			"2026-09-30T05:00:00.000Z",
			"2026-09-02T05:00:00.000Z",
		]);
		expect(groups[0]?.comment).toBe("after run");
		expect(groups[0]?.values.get("weight")).toMatchObject({ value: 73.6, previous: 73.1 });
		expect(groups[2]?.values.get("weight")?.previous).toBeNull();
	});

	it("preserves equal-time submissions with the same metric and separate comments", () => {
		const at = "2026-10-08T04:38:00.000Z";
		const groups = groupReadings([
			reading("first", "weight", 70, at, "Morning"),
			reading("second", "weight", 72, at, "After run"),
		]);
		expect(
			groups.map(({ id, values, comment }) => ({
				id,
				comment,
				value: values.get("weight")?.value,
			})),
		).toEqual([
			{ value: 70, id: "first", comment: "Morning" },
			{ value: 72, id: "second", comment: "After run" },
		]);
	});

	it("groups consecutive readings into month sections in the given time zone", () => {
		const sections = groupByMonth(
			testFormatters,
			groupReadings(readings),
			TimeZone.make("UTC"),
			true,
		);
		expect(sections.map(({ label, groups, partial }) => [label, groups.length, partial])).toEqual([
			["October 2026", 1, false],
			["September 2026", 2, true],
		]);
		expect(
			groupByMonth(
				testFormatters,
				groupReadings([reading("x", "weight", 1, "2026-09-30T20:00:00.000Z")]),
				TimeZone.make("Asia/Kolkata"),
				false,
			)[0]?.label,
		).toBe("October 2026");
	});
});
