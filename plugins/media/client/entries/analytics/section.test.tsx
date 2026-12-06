import { afterEach, describe, expect } from "bun:test";

import type { AnalyticsSectionProps } from "@ryot-app/plugin-client-sdk/plugin";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
	waitForMessagePortMacrotask,
} from "@ryot-app/plugin-client-sdk/testing";
import { Effect } from "@ryot-app/plugin-kit/effect";
import { PluginId, PluginPackageId, TimeZone } from "@ryot-app/plugin-kit/schema";
import { bindTestRequest } from "@ryot-app/ryotql-recipes/test-utils";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { reportingSelectionResponse } from "../../../tests/client/analytics-fixture";
import { servedEventName } from "../../../tests/client/served-names";
import { mediaMessages } from "../../../tests/client/test-support";
import MediaAnalyticsSection from "./section";

afterEach(disposePluginBridges);

const OTHER_OWNER_PACKAGE_ID = PluginPackageId.make("ryot/other-owner");

const scopeFor = (pluginId = "media-owner"): AnalyticsSectionProps => ({
	timeZone: TimeZone.make("UTC"),
	reference: { kind: "local", pluginId: PluginId.make(pluginId) },
	selection: { grouping: "day", comparison: "none", range: { days: 7, kind: "rolling" } },
});

function FixedPeriodAnalyticsHost() {
	return (
		<MediaAnalyticsSection
			{...scopeFor()}
			selection={{
				grouping: "day",
				comparison: "none",
				range: { kind: "custom", endDate: "2026-09-07", startDate: "2026-09-01" },
			}}
		/>
	);
}

function AnalyticsHost() {
	const [scope, setScope] = useState(scopeFor());
	return (
		<>
			<h1>Analytics host</h1>
			<button
				type="button"
				onClick={() =>
					setScope((current) => ({
						...current,
						timeZone: TimeZone.make("America/Los_Angeles"),
						selection: {
							grouping: "week",
							comparison: "none",
							range: { days: 30, kind: "rolling" },
						},
					}))
				}
			>
				Change reporting scope
			</button>
			<button
				type="button"
				onClick={() => setScope((current) => ({ ...current, ...scopeFor("media-other") }))}
			>
				Change owner
			</button>
			<MediaAnalyticsSection {...scope} />
		</>
	);
}

const mountSection = (clock: ReturnType<typeof createTestRyotClock>, Component = AnalyticsHost) =>
	mountPluginPage(Component, {
		bootstrap: clock.bootstrap,
		location: routeLocation("/v/analytics"),
		catalogs: [mediaMessages("media-owner")],
		queryExecution: () => ({ weekStart: 1, now: clock.now(), timeZone: TimeZone.make("UTC") }),
		page: {
			...savedViewPageContext({
				settings: {},
				savedViewId: "analytics",
				rendererName: "analytics",
				dataSources: { queries: {} },
				view: { name: "Analytics", icon: "chart-column" },
			}),
			contributors: [
				pluginContributor({ name: "Media", pluginId: "media-owner", packageId: PLUGIN_PACKAGE_ID }),
				pluginContributor({
					name: "Other owner",
					pluginId: "media-other",
					packageId: OTHER_OWNER_PACKAGE_ID,
				}),
			],
		},
	});

const aggregate = (items: readonly Record<string, null | number | string>[]) => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const labels = (items: readonly Readonly<Record<string, unknown>>[] = []) => ({
	items,
	type: "rows" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const summaryResponse = (pending = 0) => ({
	data: {
		labels: labels(),
		currentTypes: aggregate([]),
		previousTypes: aggregate([]),
		currentReviews: aggregate([]),
		previousReviews: aggregate([]),
		undated: aggregate([{ count: 0 }]),
		selection: reportingSelectionResponse({}),
		processing: aggregate([{ pending, failed: 0 }]),
		currentActiveDays: aggregate([{ activeDays: 0 }]),
		previousActiveDays: aggregate([{ activeDays: 0 }]),
	},
});

const reportRequests = (page: ReturnType<typeof mountSection>) => page.queryRequests("processing");
const queryText = (request: ReturnType<ReturnType<typeof mountSection>["queryRequests"]>[number]) =>
	JSON.stringify(bindTestRequest(request.request));
const waitForRequest = <Request,>(get: () => readonly Request[]) =>
	waitFor(() => {
		const request = get()[0];
		assert(request);
		return request;
	});

const replyReport = (page: ReturnType<typeof mountSection>, requestId: string, pending = 0) =>
	page.replyQuery(requestId, { outcome: "success", response: summaryResponse(pending) });

describe("media analytics section", () => {
	it.live(
		"retries the primary report and mounts accessible tabs lazily",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				try {
					const first = yield* Effect.promise(() => waitForRequest(() => reportRequests(page)));
					expect(screen.getByRole("status").textContent).toContain("Loading…");
					page.replyQuery(first.requestId, { outcome: "failure", reason: "query-failed" });
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.getByRole("alert").textContent).toContain(
								"Could not load this content.",
							),
						),
					);

					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Retry" }));
					});
					const retry = yield* Effect.promise(() =>
						waitFor(() => {
							const request = reportRequests(page)[1];
							assert(request);
							return request;
						}),
					);
					replyReport(page, retry.requestId);
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("tablist")).toBeDefined()),
					);
					expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
					expect(screen.getByRole("tab", { name: "Charts" }).getAttribute("aria-selected")).toBe(
						"true",
					);
					const panel = screen.getByRole("tabpanel");
					expect(panel.getAttribute("aria-labelledby")).toBe(
						screen.getByRole("tab", { name: "Charts" }).id,
					);
					expect(page.queryRequests("ranking")).toHaveLength(0);

					act(() => {
						fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.getByRole("tab", { name: "Rankings" }).getAttribute("aria-selected"),
							).toBe("true"),
						),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("ranking").length).toBeGreaterThan(0)),
					);
					expect(page.queryRequests("records")).toHaveLength(0);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"refreshes a pending summary on a page refresh without polling",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-11-01T18:00:00Z")));
				const page = mountSection(clock);
				try {
					const first = yield* Effect.promise(() => waitForRequest(() => reportRequests(page)));
					replyReport(page, first.requestId, 1);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.getByText("Consumption is still processing. Values shown may change."),
							).toBeDefined(),
						),
					);
					yield* Effect.promise(() => clock.advance(5000));
					expect(reportRequests(page)).toHaveLength(1);
					page.send({ type: "page-refresh" });
					yield* Effect.promise(() => clock.advance(0));
					yield* Effect.promise(() => clock.advance(250));
					const ready = yield* Effect.promise(() =>
						waitFor(() => {
							const request = reportRequests(page)[1];
							assert(request);
							return request;
						}),
					);
					expect(queryText(ready)).toBe(queryText(first));
					replyReport(page, ready.requestId);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.queryByText("Consumption is still processing. Values shown may change."),
							).toBeNull(),
						),
					);
					yield* Effect.promise(() => clock.advance(5000));
					expect(reportRequests(page)).toHaveLength(2);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"retains report content after a failed refresh and retries the report",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-11-01T18:00:00Z")));
				const page = mountSection(clock);
				try {
					const firstReport = yield* Effect.promise(() =>
						waitForRequest(() => reportRequests(page)),
					);
					replyReport(page, firstReport.requestId, 1);
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("tablist")).toBeDefined()),
					);

					yield* Effect.promise(() => clock.advance(5000));
					expect(reportRequests(page)).toHaveLength(1);
					page.send({ type: "page-refresh" });
					yield* Effect.promise(() => clock.advance(0));
					yield* Effect.promise(() => clock.advance(250));
					const refresh = yield* Effect.promise(() =>
						waitFor(() => {
							const request = reportRequests(page)[1];
							assert(request);
							return request;
						}),
					);
					page.replyQuery(refresh.requestId, { outcome: "failure", reason: "query-failed" });
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.getByRole("alert").textContent).toContain(
								"Could not refresh. Showing the last loaded values.",
							),
						),
					);
					expect(screen.getByRole("tablist")).toBeDefined();

					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Retry" }));
					});
					const retry = yield* Effect.promise(() =>
						waitFor(() => {
							const request = reportRequests(page)[2];
							assert(request);
							return request;
						}),
					);
					replyReport(page, retry.requestId);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.queryByText("Consumption is still processing. Values shown may change."),
							).toBeNull(),
						),
					);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"closes records on an owner change and ignores the late old-owner response",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-11-01T18:00:00Z")));
				const page = mountSection(clock);
				try {
					const firstReport = yield* Effect.promise(() =>
						waitForRequest(() => reportRequests(page)),
					);
					replyReport(page, firstReport.requestId);
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("tablist")).toBeDefined()),
					);
					const change = screen.getByRole("button", { name: "Change owner" });
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "View contributing records" }));
					});
					const records = yield* Effect.promise(() =>
						waitFor(() => {
							const request = page.queryRequests("records")[0];
							assert(request);
							return request;
						}),
					);
					expect(screen.getByRole("dialog")).toBeDefined();

					act(() => {
						fireEvent.click(change);
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()),
					);
					const nextReport = yield* Effect.promise(() =>
						waitFor(() => {
							const request = reportRequests(page)[1];
							assert(request);
							return request;
						}),
					);
					expect(queryText(nextReport)).toContain("media-other");
					replyReport(page, nextReport.requestId);
					page.replyQuery(records.requestId, {
						outcome: "success",
						response: {
							data: {
								records: {
									type: "rows",
									pageInfo: { limit: 100, hasMore: false, nextCursor: null },
									items: [
										{
											facts: {},
											id: "late-record",
											mediaType: "music",
											entityId: "old-title",
											eventType: "complete",
											orderKey: "late-record",
											name: "Late old-owner record",
											occurredAt: "2026-10-29T12:00:00Z",
											orderCreatedAt: "2026-10-29T12:00:00Z",
											eventLabel: servedEventName("complete"),
											contribution: {
												titleCompletions: 1,
												episodeCompletions: 0,
												activeObservation: true,
												attribution: { kind: "instant", value: "2026-10-29T12:00:00Z" },
											},
										},
									],
								},
							},
						},
					});
					yield* waitForMessagePortMacrotask;
					expect(screen.queryByRole("dialog")).toBeNull();
					expect(screen.queryByText("Late old-owner record")).toBeNull();
					expect(page.queryRequests("records")).toHaveLength(1);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"opens one ranking records dialog and restores focus after Escape",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-10-15T12:00:00Z")));
				const page = mountSection(clock, FixedPeriodAnalyticsHost);
				try {
					const report = yield* Effect.promise(() => waitForRequest(() => reportRequests(page)));
					replyReport(page, report.requestId);
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("tablist")).toBeDefined()),
					);

					act(() => {
						fireEvent.click(screen.getByRole("tab", { name: "Rankings" }));
					});
					const ranking = yield* Effect.promise(() =>
						waitForRequest(() => page.queryRequests("ranking")),
					);
					expect(queryText(ranking)).toContain("2026-09-01");
					expect(queryText(ranking)).toContain("2026-09-07");
					page.replyQuery(ranking.requestId, {
						outcome: "success",
						response: {
							data: {
								labels: labels([
									{
										slug: "book",
										label: { namespace: "media-owner", key: "entity-schema.book.name" },
									},
								]),
								ranking: {
									type: "aggregate",
									pageInfo: { limit: 100, hasMore: false, nextCursor: null },
									items: [
										{
											mediaType: "book",
											titleCompletions: 1,
											name: "Ranked title",
											activeObservations: 1,
											episodeCompletions: 0,
											entityId: "title/ranked-title",
										},
									],
								},
							},
						},
					});
					const action = yield* Effect.promise(() =>
						waitFor(() =>
							screen.getByRole("button", { name: "View records contributing to Ranked title" }),
						),
					);
					action.focus();
					act(() => {
						fireEvent.click(action);
					});

					const records = yield* Effect.promise(() =>
						waitForRequest(() => page.queryRequests("records")),
					);
					expect(page.queryRequests("records")).toHaveLength(1);
					expect(queryText(records)).toContain("title/ranked-title");
					expect(queryText(records)).toContain("2026-09-01");
					expect(queryText(records)).toContain("2026-09-07");
					const dialog = yield* Effect.promise(() => waitFor(() => screen.getByRole("dialog")));
					expect(screen.getAllByRole("dialog")).toHaveLength(1);
					expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);

					page.replyQuery(records.requestId, {
						outcome: "success",
						response: {
							data: {
								records: {
									type: "rows",
									pageInfo: { limit: 100, hasMore: false, nextCursor: null },
									items: [
										{
											facts: {},
											mediaType: "book",
											eventType: "progress",
											id: "record/ranked-title",
											entityId: "title/ranked-title",
											name: "One contributing record",
											orderKey: "record/ranked-title",
											occurredAt: "2026-09-04T12:00:00Z",
											orderCreatedAt: "2026-09-04T12:00:00Z",
											eventLabel: servedEventName("progress"),
											label: { namespace: "media-owner", key: "entity-schema.book.name" },
											contribution: {
												titleCompletions: 1,
												episodeCompletions: 0,
												activeObservation: true,
												attribution: { kind: "instant", value: "2026-09-04T12:00:00Z" },
											},
										},
									],
								},
							},
						},
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(within(dialog).getByText("One contributing record")).toBeDefined(),
						),
					);
					expect(within(dialog).getAllByRole("row")).toHaveLength(2);
					expect(page.queryRequests("records")).toHaveLength(1);

					act(() => {
						fireEvent.keyDown(dialog, { key: "Escape" });
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.queryAllByRole("dialog", { hidden: true })).toHaveLength(0),
						),
					);
					yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(action)));
					expect(page.queryRequests("records")).toHaveLength(1);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);
});
