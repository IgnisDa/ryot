import { afterEach, describe, expect } from "bun:test";

import { usePeriodCaption } from "@ryot-io/plugin-client-sdk/plugin";
import { useReportedPages, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, type ComponentType, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { reportingSelectionResponse, zeroMeasures } from "../../tests/client/analytics-fixture";
import type { AnalyticsInput } from "./model";
import {
	mediaAnalyticsRankingQuery,
	mediaAnalyticsRecordsQuery,
	mediaAnalyticsSummaryQuery,
	mediaAnalyticsTrendQuery,
} from "./queries";

afterEach(disposePluginBridges);
const documentText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const input = {
	timeZone: TimeZone.make("America/New_York"),
	reference: { kind: "local", pluginId: PluginId.make("media-owner") },
	selection: {
		grouping: "day",
		comparison: "previous-period",
		range: { days: 7, kind: "rolling" },
	},
} as const;
const aggregate = (items: readonly Record<string, null | number | string>[]) => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const labels = {
	items: [],
	type: "rows" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
};
const reportResponse = (argumentsValue: Readonly<Record<string, unknown>> = {}) => ({
	data: {
		labels,
		currentTypes: aggregate([]),
		previousTypes: aggregate([]),
		currentReviews: aggregate([]),
		previousReviews: aggregate([]),
		undated: aggregate([{ count: 0 }]),
		currentActiveDays: aggregate([{ activeDays: 0 }]),
		processing: aggregate([{ failed: 0, pending: 0 }]),
		previousActiveDays: aggregate([{ activeDays: 0 }]),
		selection: reportingSelectionResponse(argumentsValue),
	},
});
const cursorResponse = (key: "ranking" | "records", nextCursor: null | string) => ({
	data: {
		labels,
		[key]:
			key === "ranking"
				? {
						items: [],
						type: "aggregate" as const,
						pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
					}
				: {
						items: [],
						type: "rows" as const,
						pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
					},
	},
});

function UnmountProbe() {
	const [visible, setVisible] = useState(true);
	return (
		<>
			<button onClick={() => setVisible(false)}>Hide</button>
			{visible ? <ReportProbe /> : null}
		</>
	);
}
function RankingProbe() {
	const query = useReportedPages(mediaAnalyticsRankingQuery, input);
	return (
		<>
			<button onClick={query.fetchNextPage}>More</button>
			<output>{query.pages.length} pages</output>
			<output aria-label="Page clock">{query.pages.at(-1)?.reporting.now ?? "None"}</output>
		</>
	);
}
function RecordsProbe() {
	const query = useReportedPages(mediaAnalyticsRecordsQuery, {
		...input,
		hour: 1,
		entityId: "original-title",
	});
	return (
		<>
			<button onClick={query.fetchNextPage}>More</button>
			<output>{query.pages.length} pages</output>
			<output aria-label="Page clock">{query.pages.at(-1)?.reporting.now ?? "None"}</output>
		</>
	);
}
function ReportProbe() {
	const periodCaption = usePeriodCaption();
	const query = useRyotQuery(mediaAnalyticsSummaryQuery, input);
	return (
		<>
			<button onClick={query.refetch}>Refresh report</button>
			<output>{query.data?.processing ?? "Loading"}</output>
			<output aria-label="Period">
				{query.data === undefined ? "" : periodCaption(query.data.reporting.resolved.current)}
			</output>
			<output aria-label="Previous">
				{query.data === undefined ? "" : periodCaption(query.data.reporting.resolved.previous)}
			</output>
		</>
	);
}
const hourRow = { ...zeroMeasures, hour: 1, titleCompletions: 1, minutesRecorded: 2.125 };
const monthProbe = (selected: AnalyticsInput): ComponentType =>
	function MonthProbe() {
		const periodCaption = usePeriodCaption();
		const summary = useRyotQuery(mediaAnalyticsSummaryQuery, selected);
		const trend = useRyotQuery(mediaAnalyticsTrendQuery, selected);
		return (
			<>
				<output aria-label="Month current">
					{summary.data === undefined
						? "None"
						: periodCaption(summary.data.reporting.resolved.current)}
				</output>
				<output aria-label="Month prior">
					{summary.data === undefined
						? "None"
						: periodCaption(summary.data.reporting.resolved.previous)}
				</output>
				<output aria-label="Prior chart">
					{trend.data === undefined ? "None" : periodCaption(trend.data.previous?.period ?? null)}
				</output>
			</>
		);
	};
const mount = (clock: ReturnType<typeof createTestRyotClock>, Probe: ComponentType) =>
	mountPluginPage(Probe, {
		bootstrap: clock.bootstrap,
		location: routeLocation("/v/k/analytics"),
		queryExecution: () => ({
			weekStart: 1,
			now: clock.now(),
			timeZone: TimeZone.make("America/New_York"),
		}),
		page: {
			...savedViewPageContext({
				settings: {},
				savedViewId: "analytics",
				rendererName: "analytics",
				dataSources: { queries: {} },
				view: { icon: "chart", name: "Analytics" },
			}),
			contributors: ["media-owner", "media-other"].map((pluginId) =>
				pluginContributor({ pluginId, name: "Media", packageId: PLUGIN_PACKAGE_ID }),
			),
		},
	});
const chartRequests = (page: ReturnType<typeof mount>) =>
	page
		.queryRequests()
		.filter(
			({ request: executionRequest }) =>
				!Object.hasOwn(bindTestRequest(executionRequest).queries, "processing"),
		);
const replyCharts = (page: ReturnType<typeof mount>, requests = chartRequests(page)) => {
	for (const request of requests) {
		const queries = bindTestRequest(request.request).queries;
		page.replyQuery(request.requestId, {
			outcome: "success",
			response: {
				data: Object.hasOwn(queries, "hourly")
					? { hourly: aggregate([hourRow]) }
					: {
							current: aggregate([]),
							selection: reportingSelectionResponse(request.request.arguments ?? {}),
							...(Object.hasOwn(queries, "previous") ? { previous: aggregate([]) } : {}),
						},
			},
		});
	}
};

describe("Media analytics query adapters", () => {
	for (const sample of [
		{
			offset: -1,
			current: "Feb 1 – 28, 2026",
			previous: "Jan 1 – 31, 2026",
			end: "2026-03-01T05:00:00.000Z",
			start: "2026-02-01T05:00:00.000Z",
			previousStart: "2026-01-01T05:00:00.000Z",
		},
		{
			offset: 0,
			current: "Mar 1 – 31, 2026",
			previous: "Feb 1 – 28, 2026",
			end: "2026-04-01T04:00:00.000Z",
			start: "2026-03-01T05:00:00.000Z",
			previousStart: "2026-02-01T05:00:00.000Z",
		},
	] as const) {
		it.live(
			`resolves actual unequal calendar comparison dates and DST boundaries for offset ${sample.offset}`,
			() =>
				Effect.gen(function* () {
					const clock = createTestRyotClock();
					const selected = {
						...input,
						selection: {
							...input.selection,
							range: { unit: "month", kind: "calendar", offset: sample.offset },
						},
					} as const;
					yield* Effect.promise(() => clock.setTime(Date.parse("2026-03-15T12:00:00Z")));
					const page = mount(clock, monthProbe(selected));
					try {
						yield* Effect.promise(() =>
							waitFor(() => expect(page.queryRequests()).toHaveLength(2)),
						);
						for (const request of page.queryRequests("processing")) {
							expect(request.request.arguments).toMatchObject({
								range: sample.offset === 0 ? "this-month" : "previous-month",
							});
							expect(request.request.arguments).toMatchObject({
								range: sample.offset === 0 ? "this-month" : "previous-month",
							});
							expect(request.request.arguments).toMatchObject({
								range: sample.offset === 0 ? "this-month" : "previous-month",
							});
							page.replyQuery(request.requestId, {
								outcome: "success",
								response: reportResponse(request.request.arguments ?? {}),
							});
						}
						replyCharts(page);
						yield* Effect.promise(() =>
							waitFor(() =>
								expect(screen.getByLabelText("Month current").textContent).toBe(sample.current),
							),
						);
						expect(screen.getByLabelText("Month prior").textContent).toBe(sample.previous);
						yield* Effect.promise(() =>
							waitFor(() =>
								expect(screen.getByLabelText("Prior chart").textContent).toBe(sample.previous),
							),
						);
					} finally {
						page.dispose();
						yield* Effect.promise(() => clock.dispose());
					}
				}),
			testTimeout,
		);
	}
	for (const { key, Probe } of [
		{ key: "ranking", Probe: RankingProbe },
		{ key: "records", Probe: RecordsProbe },
	] as const) {
		it.live(
			`pins ${key} continuations to the first page as the execution clock moves`,
			() =>
				Effect.gen(function* () {
					const clock = createTestRyotClock();
					yield* Effect.promise(() => clock.setTime(Date.parse("2026-11-01T18:00:00Z")));
					const page = mount(clock, Probe);
					try {
						yield* Effect.promise(() =>
							waitFor(() => expect(page.queryRequests(key)).toHaveLength(1)),
						);
						for (const request of page.queryRequests(key)) {
							page.replyQuery(request.requestId, {
								outcome: "success",
								response: cursorResponse(key, "first-cursor"),
							});
						}
						yield* Effect.promise(() =>
							waitFor(() => expect(screen.getByText("1 pages")).toBeDefined()),
						);
						yield* Effect.promise(() => clock.setTime(Date.parse("2026-11-02T18:00:00Z")));
						act(() => {
							fireEvent.click(screen.getByRole("button", { name: "More" }));
						});
						yield* Effect.promise(() =>
							waitFor(() => expect(page.queryRequests(key)).toHaveLength(2)),
						);
						for (const request of page.queryRequests(key).slice(1)) {
							const text = yield* documentText(bindTestRequest(request.request));
							expect(text).toContain("first-cursor");
							expect(request.request.arguments).toMatchObject({ range: "rolling-7" });
							if (key === "records") {
								expect(text).toContain("original-title");
								expect(text).toContain("localHour");
							}
							page.replyQuery(request.requestId, {
								outcome: "success",
								response: cursorResponse(key, "second-cursor"),
							});
						}
						yield* Effect.promise(() =>
							waitFor(() => expect(screen.getByText("2 pages")).toBeDefined()),
						);
						expect(screen.getByLabelText("Page clock").textContent).toBe(
							String(Date.parse("2026-11-02T18:00:00Z")),
						);
					} finally {
						page.dispose();
						yield* Effect.promise(() => clock.dispose());
					}
				}),
			testTimeout,
		);
	}
	it.live(
		"cancels the summary request when the section unmounts",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mount(clock, UnmountProbe);
				try {
					yield* Effect.promise(() => waitFor(() => expect(page.queryRequests()).toHaveLength(1)));
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Hide" }));
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								page.clientMessages().filter((message) => message.type === "ryotql-cancel"),
							).toHaveLength(1),
						),
					);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);
});
