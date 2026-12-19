import { describe, expect, it } from "bun:test";

import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { testFormatters, testText } from "@ryot-io/kernel-messages/testing";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";

import {
	CalendarHeatmap,
	type CalendarHeatmapDay,
	CoverageBar,
	formatReportingDateTime,
	HourlyHistogram,
	PeriodTrendChart,
	type PeriodTrendChartProps,
	type PeriodTrendPoint,
	Sparkline,
	TimeSeriesChart,
	type TimeSeriesChartProps,
	type TimeSeriesChartSeries,
	type TimeSeriesPoint,
} from "./charts";
import { render } from "./i18n.test-support";
import { countUnit, durationUnit } from "./metric-format";
import { RankedBarList } from "./ranked-bar-list";

const plural = (one: string, other: string) => countUnit((count) => (count === 1 ? one : other));

const renderHeatmap = (
	days: ReadonlyArray<CalendarHeatmapDay>,
	weekStart: 0 | 1 = 1,
	onSelect?: (day: CalendarHeatmapDay) => void,
) =>
	render(
		<CalendarHeatmap
			days={days}
			compact={false}
			onSelect={onSelect}
			weekStart={weekStart}
			ariaLabel={testText("Activity")}
			unit={plural("event", "events")}
		/>,
	);

const cellsOf = (container: HTMLElement) => [
	...container.querySelectorAll<SVGRectElement>(".ts-chart__rect rect"),
];

const cellOn = (container: HTMLElement, date: string) =>
	container.querySelector(`.ts-chart__rect rect[data-ts-key$=":${date}"]`);

describe("CalendarHeatmap", () => {
	it("spans whole weeks between the earliest and latest day and leaves missing and unknown days blank", () => {
		const { container } = renderHeatmap([
			{ value: 3, date: "2026-09-25" },
			{ value: null, date: "2026-09-03" },
			{ value: 1, date: "2026-09-02" },
		]);

		expect(cellsOf(container)).toHaveLength(2);
		expect(screen.getByRole("img", { name: "Activity" }).getAttribute("viewBox")).toBe(
			"0 0 112 121",
		);
	});

	it("labels the first month and the weeks where later months begin, with the level legend", () => {
		const { container } = renderHeatmap([
			{ value: 1, date: "2026-09-07" },
			{ value: 2, date: "2026-11-08" },
		]);

		const labels = [...container.querySelectorAll("svg text")].map((label) => label.textContent);
		for (const label of ["Sep", "Oct", "Nov", "Mon", "Wed", "Fri"]) {
			expect(labels).toContain(label);
		}
		expect(container.textContent).toContain("Less");
		expect(container.textContent).toContain("More");
	});

	it("places the first day in its weekday row for the chosen week start", () => {
		const week = [
			{ value: 1, date: "2026-09-20" },
			{ value: 1, date: "2026-09-26" },
		];
		const sundayStart = renderHeatmap(week, 0);
		const sundayFirstRow = cellOn(sundayStart.container, "2026-09-20")?.getAttribute("y");
		const sundayViewBox = screen.getByRole("img").getAttribute("viewBox");
		sundayStart.unmount();
		const mondayStart = renderHeatmap(week, 1);

		expect(sundayViewBox).toBe("0 0 67 121");
		expect(sundayFirstRow).toBe("17.5");
		expect(screen.getByRole("img").getAttribute("viewBox")).toBe("0 0 82 121");
		expect(cellOn(mondayStart.container, "2026-09-20")?.getAttribute("y")).toBe("107.5");
	});

	it("buckets zero into level 0 and positive values into five levels of the maximum", () => {
		const { container } = renderHeatmap(
			[0, 2, 4, 6, 8, 10, 1].map((value, index) => ({ value, date: `2026-09-${21 + index}` })),
		);

		expect(cellsOf(container).map((cell) => cell.getAttribute("fill"))).toEqual([
			"var(--chart-seq-0)",
			"var(--chart-seq-1)",
			"var(--chart-seq-2)",
			"var(--chart-seq-3)",
			"var(--chart-seq-4)",
			"var(--chart-seq-5)",
			"var(--chart-seq-1)",
		]);
	});

	it("shows the formatted day in a tooltip when keyboard focus enters the chart", () => {
		renderHeatmap([
			{ value: 4, date: "2026-09-21" },
			{ value: 0, date: "2026-09-22" },
		]);

		fireEvent.focus(screen.getByRole("img", { name: "Activity" }));

		expect(screen.getByText("4 events · Sep 21, 2026")).toBeDefined();
	});

	it("lists exact values, including unknown days, with record links for known days", () => {
		const selected: string[] = [];
		renderHeatmap(
			[
				{ value: 4, date: "2026-09-21" },
				{ value: null, date: "2026-09-22" },
			],
			1,
			(day) => selected.push(day.date),
		);
		fireEvent.click(screen.getByRole("radio", { name: "Table" }));
		const table = screen.getByRole("table", { name: "Activity exact values" });
		expect(within(table).getByText("Not recorded")).toBeDefined();
		expect(within(table).getAllByRole("button")).toHaveLength(1);
		fireEvent.click(within(table).getByRole("button", { name: /Sep 21, 2026/ }));
		expect(selected).toEqual(["2026-09-21"]);
	});

	it("summarises active days and the longest run of consecutive active days", () => {
		renderHeatmap([
			{ value: 1, date: "2026-09-01" },
			{ value: 2, date: "2026-09-02" },
			{ value: 0, date: "2026-09-03" },
			{ value: 1, date: "2026-09-04" },
			{ value: 1, date: "2026-09-06" },
		]);

		const summary = screen.getAllByRole("term").map((term) => term.parentElement?.textContent);
		expect(summary).toEqual(["Active days4 of 5", "Longest streak2 days"]);
	});

	it("renders nothing without days", () => {
		const { container } = renderHeatmap([]);

		expect(container.innerHTML).toBe("");
	});
});

describe("formatReportingDateTime", () => {
	it("formats an instant in the reporting time zone", () => {
		expect(
			formatReportingDateTime(
				testFormatters,
				"2026-09-02T01:30:00.000Z",
				TimeZone.make("America/New_York"),
			),
		).toMatch(/^Sep 1, 2026(?:,| at)\s9:30\sPM$/u);
	});
});

describe("RankedBarList", () => {
	it("orders rows by descending value with formatted values and proportional bars", () => {
		render(
			<RankedBarList
				formatValue={(row) => `${row.value} events`}
				rows={[
					{ value: 5, key: "unit", label: testText("Units") },
					{ value: 20, key: "record", label: testText("Records") },
					{ value: 10, key: "task", label: testText("Tasks") },
				]}
			/>,
		);

		const items = within(screen.getByRole("list")).getAllByRole("listitem");
		expect(items.map((item) => item.textContent)).toEqual([
			"Records20 events",
			"Tasks10 events",
			"Units5 events",
		]);
		expect(
			items.map((item) => item.querySelector<HTMLElement>(".bg-chart-accent")?.style.width),
		).toEqual(["100%", "50%", "25%"]);
	});
});

const DAY_MS = 86_400_000;

const septemberOn = (day: number) => new Date(Date.UTC(2026, 8, day)).toISOString();

const seriesOf = (days: ReadonlyArray<number>, value: number): ReadonlyArray<TimeSeriesPoint> =>
	days.map((day) => ({ value, at: septemberOn(day) }));

describe("Sparkline", () => {
	it("draws no line with fewer than two points but keeps the accessible name", () => {
		const { container } = render(
			<Sparkline
				tone="accent"
				points={seriesOf([2], 80)}
				ariaLabel={testText("Temperature trend")}
			/>,
		);

		expect(screen.getByRole("img", { name: "Temperature trend" })).toBeDefined();
		expect(container.querySelector("path")).toBeNull();
	});

	it("draws the line in the tone color with an emphasised last point", () => {
		const { container } = render(
			<Sparkline
				tone="muted"
				points={seriesOf([3, 1, 2], 80)}
				ariaLabel={testText("Temperature trend")}
			/>,
		);

		expect(container.querySelector(".ts-chart__line path")?.getAttribute("stroke")).toBe(
			"var(--border-strong)",
		);
		expect(container.querySelectorAll(".ts-chart__dot circle")).toHaveLength(1);
	});

	it("keeps null values as line breaks and highlights the last known point", () => {
		const { container } = render(
			<Sparkline
				tone="accent"
				ariaLabel={testText("Temperature trend")}
				points={[
					{ value: 70, at: septemberOn(2) },
					{ value: null, at: septemberOn(3) },
					{ value: 74, at: septemberOn(4) },
					{ value: null, at: septemberOn(5) },
				]}
			/>,
		);

		expect(container.querySelectorAll(".ts-chart__line path")).toHaveLength(2);
		expect(container.querySelectorAll(".ts-chart__dot circle")).toHaveLength(1);
	});

	it("draws known zeros on both sides of a gap and keeps missing-only or single-known inputs safe", () => {
		const zeros = render(
			<Sparkline
				tone="accent"
				ariaLabel={testText("Temperature trend")}
				points={[
					{ value: 0, at: septemberOn(2) },
					{ value: 0, at: septemberOn(3) },
					{ value: null, at: septemberOn(4) },
					{ value: 0, at: septemberOn(5) },
					{ value: 0, at: septemberOn(6) },
				]}
			/>,
		);
		expect(zeros.container.querySelectorAll(".ts-chart__line path")).toHaveLength(2);
		expect(zeros.container.querySelectorAll(".ts-chart__dot circle")).toHaveLength(1);
		expect(zeros.container.innerHTML).not.toMatch(/NaN|Infinity/);
		zeros.unmount();

		for (const points of [
			[
				{ value: null, at: septemberOn(2) },
				{ value: null, at: septemberOn(3) },
			],
			[
				{ value: null, at: septemberOn(2) },
				{ value: 80, at: septemberOn(3) },
			],
		]) {
			const placeholder = render(
				<Sparkline tone="accent" points={points} ariaLabel={testText("Temperature trend")} />,
			);
			expect(screen.getByRole("img", { name: "Temperature trend" })).toBeDefined();
			expect(placeholder.container.querySelector("svg")).toBeNull();
			expect(placeholder.container.innerHTML).not.toMatch(/NaN|Infinity/);
			placeholder.unmount();
		}
	});
});

const renderTimeSeries = (overrides: Partial<TimeSeriesChartProps> = {}) =>
	render(
		<TimeSeriesChart
			compact={false}
			gapMs={3 * DAY_MS}
			ariaLabel={testText("Temperature over time")}
			range={{ endAt: septemberOn(30), startAt: septemberOn(1) }}
			primary={{
				label: testText("Temperature"),
				trend: seriesOf([2, 3, 4, 5], 80),
				readings: seriesOf([2, 3, 4, 5], 80),
				formatValue: (value) => `${value} °F`,
			}}
			{...overrides}
		/>,
	);

const humidity = (readingDays: ReadonlyArray<number>): TimeSeriesChartSeries => ({
	label: testText("Humidity"),
	trend: seriesOf(readingDays, 20),
	formatValue: (value) => `${value}%`,
	readings: seriesOf(readingDays, 20),
});

describe("TimeSeriesChart", () => {
	it("keeps one trend segment while consecutive points are within the gap", () => {
		const { container } = renderTimeSeries();

		expect(container.querySelectorAll(".ts-chart__line path")).toHaveLength(1);
	});

	it("breaks the trend path between consecutive points further apart than the gap", () => {
		const { container } = renderTimeSeries({
			primary: {
				label: testText("Temperature"),
				trend: seriesOf([2, 3, 20, 21], 80),
				formatValue: (value) => `${value} °F`,
				readings: seriesOf([2, 3, 20, 21], 80),
			},
		});

		expect(container.querySelectorAll(".ts-chart__line path")).toHaveLength(2);
	});

	it("draws the right-hand axis only when a compare series is given", () => {
		const withoutCompare = renderTimeSeries();
		const axisLabelsWithout = screen.queryAllByText(/%$/);
		withoutCompare.unmount();
		renderTimeSeries({ compare: humidity([2, 3]) });

		expect(axisLabelsWithout).toHaveLength(0);
		expect(screen.queryAllByText(/%$/).length).toBeGreaterThan(0);
	});

	it("shows the reading, its trend and the compare reading logged within two days", () => {
		renderTimeSeries({ compare: humidity([3]) });

		fireEvent.focus(screen.getByRole("img", { name: "Temperature over time" }));

		const tooltip = screen.getByRole("status", { hidden: true });
		expect(tooltip.textContent).toContain("Temperature80 °F");
		expect(tooltip.textContent).toContain("Trend80 °F");
		expect(tooltip.textContent).toContain("Humidity20%");
	});

	it("reports the compare series as not logged when its reading is more than two days away", () => {
		renderTimeSeries({ compare: humidity([10]) });

		fireEvent.focus(screen.getByRole("img", { name: "Temperature over time" }));

		expect(screen.getByRole("status", { hidden: true }).textContent).toContain(
			"Humiditynot logged",
		);
	});

	it("keeps null readings out of primary and compare tooltips while preserving known zero", () => {
		const primaryFormatted: number[] = [];
		const compareFormatted: number[] = [];
		const { container } = renderTimeSeries({
			compare: {
				label: testText("Humidity"),
				trend: [{ value: null, at: septemberOn(2) }],
				formatValue: (value) => {
					compareFormatted.push(value);
					return `${value}%`;
				},
				readings: [
					{ value: null, at: septemberOn(2) },
					{ value: null, at: septemberOn(3) },
					{ value: null, at: septemberOn(4) },
				],
			},
			primary: {
				label: testText("Temperature"),
				formatValue: (value) => {
					primaryFormatted.push(value);
					return `${value} °F`;
				},
				readings: [
					{ value: 0, at: septemberOn(2) },
					{ value: null, at: septemberOn(3) },
					{ value: 74, at: septemberOn(4) },
				],
				trend: [
					{ value: 70, at: septemberOn(2) },
					{ value: null, at: septemberOn(3) },
					{ value: 74, at: septemberOn(4) },
					{ value: null, at: septemberOn(5) },
				],
			},
		});

		expect(container.querySelectorAll(".ts-chart__line path")).toHaveLength(2);
		const dots = [...container.querySelectorAll(".ts-chart__dot circle")];
		expect(dots).toHaveLength(3);
		expect(
			new Set(dots.map((dot) => `${dot.getAttribute("cx")}:${dot.getAttribute("cy")}`)).size,
		).toBe(2);

		fireEvent.focus(screen.getByRole("img", { name: "Temperature over time" }));
		const tooltip = screen.getByRole("status", { hidden: true });
		expect(tooltip.textContent).toContain("Temperature0 °F");
		expect(tooltip.textContent).toContain("Humiditynot logged");
		expect(tooltip.textContent).not.toContain("Humidity0%");
		fireEvent.keyDown(screen.getByRole("img"), { key: "ArrowRight" });
		expect(tooltip.textContent).toContain("Temperature74 °F");
		expect(tooltip.textContent).toContain("Humiditynot logged");
		expect(primaryFormatted.every(Number.isFinite)).toBe(true);
		expect(compareFormatted.every(Number.isFinite)).toBe(true);
	});
});

const losAngeles = TimeZone.make("America/Los_Angeles");

const renderPeriodTrend = (overrides: Partial<PeriodTrendChartProps<PeriodTrendPoint>> = {}) =>
	render(
		<PeriodTrendChart
			grouping="day"
			compact={false}
			timeZone={losAngeles}
			unit={durationUnit("minutes")}
			label={testText("Current period")}
			ariaLabel={testText("Recorded activity")}
			current={[
				{ value: 12.25, at: "2026-09-02T01:00:00Z" },
				{ value: null, at: "2026-09-03T01:00:00Z", detail: testText("Duration missing") },
				{ value: 0, at: "2026-09-04T01:00:00Z" },
			]}
			previous={{
				label: testText("Previous period"),
				points: [
					{ value: 12.25, at: "2026-08-02T01:00:00Z", detail: testText("Estimated") },
					{ value: 0, at: "2026-08-03T01:00:00Z" },
				],
			}}
			{...overrides}
		/>,
	);

const barFills = (container: HTMLElement) =>
	[...container.querySelectorAll(".ts-chart__bar rect, .ts-chart__bar path")].map((bar) =>
		bar.getAttribute("fill"),
	);

const axisText = (container: HTMLElement) =>
	[...container.querySelectorAll("svg text")].map((label) => label.textContent);

describe("PeriodTrendChart", () => {
	it("draws current bars over muted previous-period bars by default", () => {
		const { container } = renderPeriodTrend();
		const fills = barFills(container);
		expect(fills.filter((fill) => fill === "var(--border-emphasis)")).toHaveLength(2);
		expect(fills.filter((fill) => fill === "var(--chart-accent)")).toHaveLength(2);
		expect(screen.getByText("Current period")).toBeDefined();
		expect(screen.getByText("Previous period")).toBeDefined();
	});

	it("draws a dashed comparison line in line mode", () => {
		const { container } = renderPeriodTrend({ mark: "line" });
		const lines = [...container.querySelectorAll(".ts-chart__line path")];
		expect(lines.some((line) => line.getAttribute("stroke-dasharray") === "4 4")).toBe(true);
		expect(barFills(container)).toHaveLength(0);
	});

	it("shows each period's bucket date and provenance on keyboard focus", () => {
		renderPeriodTrend();
		fireEvent.focus(screen.getByRole("img", { name: "Recorded activity" }));
		const tooltip = screen.getByRole("status", { hidden: true });
		expect(tooltip.textContent).toContain("Sep 1, 202612m 15s");
		expect(tooltip.textContent).toContain("Aug 1, 202612m 15s · Estimated");
		fireEvent.keyDown(screen.getByRole("img"), { key: "ArrowRight" });
		expect(tooltip.textContent).toContain("Not recorded · Duration missing");
		expect(tooltip.textContent).toContain("0s");
	});

	it("labels the axis by grouping and never splits counts into fractions", () => {
		const current = [
			{ value: 1, at: "2025-12-01" },
			{ value: 3, at: "2026-01-01" },
		];
		const months = renderPeriodTrend({
			current,
			grouping: "month",
			previous: undefined,
			unit: plural("review", "reviews"),
		});
		const monthYear = testFormatters.dateTime({ month: "short", timeZone: "UTC", year: "2-digit" });
		const labels = axisText(months.container);
		for (const { at } of current) {
			expect(labels).toContain(monthYear.format(new Date(at)));
		}
		expect(labels).toEqual<unknown>(expect.arrayContaining(["0", "1", "2", "3"]));
		expect(labels.some((label) => label.includes("."))).toBe(false);
		months.unmount();
		const years = renderPeriodTrend({
			grouping: "year",
			previous: undefined,
			unit: plural("review", "reviews"),
			current: [
				{ value: 4, at: "2024-01-01" },
				{ value: 2, at: "2025-01-01" },
			],
		});
		expect(axisText(years.container)).toEqual<unknown>(expect.arrayContaining(["2024", "2025"]));
	});

	it("lists periods side by side and returns the caller's point for each period", () => {
		const selected: string[] = [];
		const current = [{ value: 0, at: "2026-09-02", id: "current-bucket" }];
		const previous = [
			{ value: 2, at: "2026-08-02", id: "previous-bucket" },
			{ value: 3, at: "2026-08-03", id: "extra-bucket" },
		];
		render(
			<PeriodTrendChart
				grouping="day"
				compact={false}
				current={current}
				timeZone={losAngeles}
				unit={plural("task", "tasks")}
				label={testText("Current period")}
				ariaLabel={testText("Recorded activity")}
				previous={{ points: previous, label: testText("Previous period") }}
				onSelect={(point, period) => selected.push(`${period}:${point.id}`)}
			/>,
		);
		fireEvent.click(screen.getByRole("radio", { name: "Table" }));
		const table = screen.getByRole("table", { name: "Recorded activity exact values" });
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((header) => header.textContent),
		).toEqual(["Period", "Current period", "Previous period"]);
		expect(within(table).getAllByRole("row")).toHaveLength(3);
		fireEvent.click(within(table).getByRole("button", { name: /Sep 2, 2026/ }));
		fireEvent.click(within(table).getByRole("button", { name: /Aug 2, 2026/ }));
		fireEvent.click(within(table).getByRole("button", { name: /Aug 3, 2026/ }));
		expect(selected).toEqual([
			"current:current-bucket",
			"previous:previous-bucket",
			"previous:extra-bucket",
		]);
	});

	it("keeps a held table view across remounts and reports view changes", () => {
		const changes: string[] = [];
		const view = { value: "table" as const, onChange: (next: string) => changes.push(next) };
		renderPeriodTrend({ view });
		expect(screen.getByRole("table", { name: "Recorded activity exact values" })).toBeDefined();
		cleanup();
		renderPeriodTrend({ view });
		expect(screen.getByRole("table", { name: "Recorded activity exact values" })).toBeDefined();
		fireEvent.click(screen.getByRole("radio", { name: "Chart" }));
		expect(changes).toEqual(["chart"]);
	});

	it("replaces the chart with an empty state when nothing was recorded", () => {
		renderPeriodTrend({
			previous: undefined,
			current: [
				{ value: 0, at: "2026-09-02" },
				{ value: null, at: "2026-09-03" },
			],
		});
		expect(screen.getByText("Nothing recorded in this period.")).toBeDefined();
		expect(screen.queryByRole("img")).toBeNull();
		cleanup();
		renderPeriodTrend({ previous: undefined, current: [{ value: null, at: "2026-09-02" }] });
		expect(screen.getByText("No recorded values in this period.")).toBeDefined();
		cleanup();
		renderPeriodTrend({ current: [], previous: undefined });
		expect(screen.getByText("No recorded values in this period.")).toBeDefined();
	});
});

describe("HourlyHistogram", () => {
	it("shows all 24 local hours, preserving missing hours and recorded zeros with accessible selection", () => {
		const selected: number[] = [];
		render(
			<HourlyHistogram
				compact={true}
				ariaLabel={testText("Hourly activity")}
				timeZone={TimeZone.make("Asia/Kolkata")}
				unit={plural("observation", "observations")}
				onSelect={(bucket) => selected.push(bucket.hour)}
				buckets={[
					{ hour: 0, value: 0 },
					{ hour: 23, value: 8, detail: testText("Exact instants only") },
				]}
			/>,
		);
		fireEvent.focus(screen.getByRole("img", { name: "Hourly activity" }));
		expect(screen.getByRole("status", { hidden: true }).textContent).toContain(
			"00:00–01:000 observations",
		);
		fireEvent.keyDown(screen.getByRole("img"), { key: "ArrowRight" });
		expect(screen.getByRole("status", { hidden: true }).textContent).toContain(
			"23:00–00:008 observations · Exact instants only",
		);
		fireEvent.click(screen.getByRole("radio", { name: "Table" }));
		const table = screen.getByRole("table");
		expect(within(table).getAllByRole("row")).toHaveLength(25);
		expect(within(table).getAllByText("Not recorded")).toHaveLength(22);
		fireEvent.click(within(table).getByRole("button", { name: /23:00–00:00/ }));
		expect(selected).toEqual([23]);
	});
});

describe("CoverageBar", () => {
	it("sizes segments by their share and names every segment for assistive technology", () => {
		const { container } = render(
			<CoverageBar
				ariaLabel={testText("Minutes coverage")}
				formatValue={(segment) => `${segment.value}`}
				segments={[
					{ value: 3, tone: "solid", key: "recorded", label: testText("Recorded") },
					{ value: 1, tone: "soft", key: "estimated", label: testText("Estimated") },
					{ value: 0, tone: "empty", key: "missing", label: testText("Missing") },
				]}
			/>,
		);
		expect(
			screen.getByRole("img", { name: "Minutes coverage: Recorded 3, Estimated 1, and Missing 0" }),
		).toBeDefined();
		expect(
			[...container.querySelectorAll<HTMLElement>("[role=img] > div")].map(
				(bar) => bar.style.width,
			),
		).toEqual(["75%", "25%"]);
	});
});
