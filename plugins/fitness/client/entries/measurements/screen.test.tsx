import { afterEach, describe, expect } from "bun:test";

import type { RowsResult, RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { testFormatters } from "@ryot-io/kernel-messages/testing";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
	waitForMessagePortMacrotask,
} from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { bindTestRequest, requireInlineDocument } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { requiresMissingEntitlement } from "../../../tests/client/entitlement-gate";
import { fitnessCatalogs } from "../../../tests/client/test-text";
import { MeasurementDialogs, useMeasurementLogger } from "../../measurements/measurement-logger";
import { ReadingLog } from "../../measurements/reading-log";
import MeasurementsPage from "./screen";

afterEach(disposePluginBridges);
const DAY_MS = 86400000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

const rows = (
	items: RowsResult["items"],
	pageInfo: { readonly hasMore: boolean; readonly nextCursor: null | string } = {
		hasMore: false,
		nextCursor: null,
	},
): RowsResult => ({ items, type: "rows", pageInfo: { limit: 100, ...pageInfo } });

const summary = (
	id: string,
	name: string,
	unit: string,
	latestValue: number,
	latestAt: string,
	pinnedAt: null | string = null,
) => ({ id, name, unit, key: id, latestAt, pinnedAt, latestValue, firstAt: latestAt });

const metrics = rows([
	summary("weight", "Weight", "kg", 73.6, daysAgo(2), daysAgo(30)),
	summary("waist", "Waist", "cm", 82, daysAgo(100), daysAgo(20)),
	summary("sugar", "Sugar level", "mg/dL", 130, daysAgo(400)),
]);
const series = (counts: readonly number[], values: readonly number[]) => ({
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
	items: counts.flatMap((count, index) => {
		const value = values[index];
		return count === 0 || value === undefined ? [] : [{ count, value, at: daysAgo(10 - index) }];
	}),
});

const reading = (
	id: string,
	metricId: string,
	name: string,
	value: number,
	occurredAt: string,
) => ({
	id,
	occurredAt,
	comment: null,
	readings: [{ value, metricId, metricName: name, id: `${id}-reading` }],
});

const readingsAt = daysAgo(2);
const loggedAt = new Date("2026-05-01T07:30").toISOString();
const logRows = rows([
	{
		...reading("r1", "weight", "Weight", 73.6, readingsAt),
		readings: [
			{ id: "r1", value: 73.6, metricId: "weight" },
			{ id: "r2", value: 130, metricId: "sugar" },
		],
	},
	reading("r3", "weight", "Weight", 73.1, daysAgo(5)),
]);

const queryData = (queries: Record<string, unknown>, metricRows: typeof metrics) =>
	Object.fromEntries(
		Object.keys(queries).map((key): [string, RyotQLResult] => {
			if (key === "metrics") {
				return [key, metricRows];
			}
			if (key === "entries") {
				return [key, logRows];
			}
			const weight = series([0, 1, 1], [0, 73, 74]);
			const waist = series([1, 0, 0], [82, 0, 0]);
			return [
				key,
				{
					type: "aggregate",
					pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
					items: [
						...weight.items.map((row) => ({
							at: row["at"],
							metricId: "weight",
							count: row["count"],
							value: row["value"],
						})),
						...waist.items.map((row) => ({
							at: row["at"],
							metricId: "waist",
							count: row["count"],
							value: row["value"],
						})),
					],
				},
			];
		}),
	);

const logMetrics = [{ unit: "kg", id: "weight", name: "Weight" }];

function ReadingLogPage() {
	return <ReadingLog metrics={logMetrics} columns={logMetrics} timeZone={TimeZone.make("UTC")} />;
}

function MeasurementLoggerPage() {
	const { log, close, retry, error, dialog, loading, trigger, setTrigger, unavailable } =
		useMeasurementLogger();
	return (
		<>
			<button type="button" onClick={log} ref={setTrigger} disabled={unavailable}>
				Log measurement
			</button>
			{error ? (
				<>
					<p>Couldn&apos;t load your measurements.</p>
					<button type="button" onClick={retry}>
						Try again
					</button>
				</>
			) : null}
			{loading ? <p>Loading measurements…</p> : null}
			<MeasurementDialogs dialog={dialog} onClose={close} trigger={trigger} />
		</>
	);
}

const openPage = (
	metricRows = metrics,
	options: {
		readonly loggerOnly?: boolean;
		readonly readingsOnly?: boolean;
		readonly entitlements?: Entitlements;
		readonly bootstrap?: ReturnType<typeof createTestRyotClock>["bootstrap"];
		readonly metricsPage?: (after: string | undefined) => null | ReturnType<typeof rows>;
		readonly readingsPage?: (after: string | undefined) => null | ReturnType<typeof rows>;
		readonly entryReadingsPage?: (
			after: string | undefined,
		) => null | undefined | ReturnType<typeof rows>;
	} = {},
) => {
	let pageComponent = MeasurementsPage;
	if (options.readingsOnly) {
		pageComponent = ReadingLogPage;
	} else if (options.loggerOnly) {
		pageComponent = MeasurementLoggerPage;
	}
	let entitlements = options.entitlements ?? ["pro"];
	const page = mountPluginPage(pageComponent, {
		catalogs: fitnessCatalogs,
		bootstrap: options.bootstrap,
		location: routeLocation("/v/all-measurements"),
		page: {
			...savedViewPageContext({
				settings: {},
				dataSources: { queries: {} },
				rendererName: "measurements",
				savedViewId: "all-measurements",
				view: { icon: "ruler", name: "Measurements" },
			}),
			contributors: [
				pluginContributor({
					name: "fitness",
					pluginId: "fitness-owner",
					packageId: PLUGIN_PACKAGE_ID,
				}),
			],
		},
	});
	const answered = new Set<string>();
	const entryReadings = new Map<string, readonly Record<string, unknown>[]>();
	const rememberEntries = (entries: ReturnType<typeof rows>) => {
		for (const entry of entries.items) {
			assert(typeof entry.id === "string");
			assert(isUnknownArray(entry.readings));
			entryReadings.set(
				entry.id,
				entry.readings.map((child) => Object.assign({}, child, { entryId: entry.id })),
			);
		}
	};
	rememberEntries(logRows);
	const answerPending = () => {
		for (const message of page.clientMessages()) {
			if (message.type === "account-request" && !answered.has(message.requestId)) {
				answered.add(message.requestId);
				page.send({
					outcome: "success",
					type: "account-result",
					requestId: message.requestId,
					account: {
						entitlements,
						preferences: { weekStart: 1, ratingScale: "hundred", timeZone: TimeZone.make("UTC") },
					},
				});
			}
		}
		for (const request of page.queryRequests()) {
			if (!answered.has(request.requestId)) {
				answered.add(request.requestId);
				if (requiresMissingEntitlement(request.request, entitlements)) {
					page.replyQuery(request.requestId, {
						outcome: "failure",
						reason: "entitlement-required",
					});
					continue;
				}
				const { queries } = requireInlineDocument(request.request);
				const bound = "averages" in queries ? undefined : bindTestRequest(request.request);
				const data = queryData(queries, metricRows);
				const metricQuery = bound?.queries.metrics;
				if (
					options.metricsPage !== undefined &&
					metricQuery?.output.type === "rows" &&
					!("averages" in queries)
				) {
					const metricPage = options.metricsPage(metricQuery.output.pagination.after);
					if (metricPage === null) {
						page.replyQuery(request.requestId, { outcome: "failure", reason: "query-failed" });
						continue;
					}
					data.metrics = metricPage;
				}
				if ("averages" in queries) {
					const metricIds = request.request.arguments?.["metricIds"];
					assert(Array.isArray(metricIds));
					data.metrics = rows(
						metricRows.items.filter((metricRow) => metricIds.includes(metricRow.id)),
					);
				}

				const readingQuery = bound?.queries.entries;
				if (options.readingsPage !== undefined && readingQuery?.output.type === "rows") {
					const readings = options.readingsPage(readingQuery.output.pagination.after);
					if (readings === null) {
						page.replyQuery(request.requestId, { outcome: "failure", reason: "query-failed" });
						continue;
					}
					rememberEntries(readings);
					data.entries = readings;
				}
				const children = bound?.queries.readings;
				if (children !== undefined) {
					if (options.entryReadingsPage !== undefined) {
						assert(children.output.type === "rows");
						const childPage = options.entryReadingsPage(children.output.pagination.after);
						if (childPage === undefined) {
							answered.delete(request.requestId);
							continue;
						}
						if (childPage === null) {
							page.replyQuery(request.requestId, { outcome: "failure", reason: "query-failed" });
							continue;
						}
						data.readings = childPage;
					} else {
						data.readings = rows([...entryReadings.values()].flat());
					}
				}
				page.replyQuery(request.requestId, { outcome: "success", response: { data } });
			}
		}
	};
	const revokeEntitlements = () => {
		entitlements = [];
	};
	return { page, answerPending, revokeEntitlements };
};

const text = (element: null | Element) => element?.textContent ?? "";

describe("measurements page", () => {
	it.live(
		"keeps equal-time submissions and their comments separate",
		() =>
			Effect.gen(function* () {
				const at = daysAgo(2);
				const { page, answerPending } = openPage(metrics, {
					readingsOnly: true,
					readingsPage: () =>
						rows([
							{ ...reading("first-entry", "weight", "Weight", 70, at), comment: "Before run" },
							{ ...reading("second-entry", "weight", "Weight", 72, at), comment: "After run" },
						]),
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getAllByRole("button", { name: /^Delete measurement from/ })).toHaveLength(
							2,
						);
					}),
				);
				expect(body.getByText("Before run")).toBeTruthy();
				expect(body.getByText("After run")).toBeTruthy();
				fireEvent.click(
					body.getAllByRole("button", { name: /^Delete measurement from/ })[1] ?? document.body,
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("alertdialog")).toBeTruthy()),
				);
				fireEvent.click(
					within(body.getByRole("alertdialog")).getByRole("button", { name: "Delete measurement" }),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>(
							objectContaining({
								input: { entryId: "second-entry" },
								type: "background-operation-request",
							}),
						),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"loads all 101 children before exposing an entry and deletes by entry ID before older entries load",
		() =>
			Effect.gen(function* () {
				let release = false;
				const cursors: Array<string | undefined> = [];
				const children = Array.from({ length: 101 }, (_, index) => ({
					value: index,
					id: `child-${index}`,
					entryId: "large-entry",
					metricId: index === 0 ? "weight" : `metric-${index}`,
				}));
				const { page, answerPending } = openPage(metrics, {
					readingsOnly: true,
					readingsPage: (after) => {
						cursors.push(after);
						return rows([reading("large-entry", "weight", "Weight", 0, readingsAt)], {
							hasMore: true,
							nextCursor: "older-entries",
						});
					},
					entryReadingsPage: (after) => {
						if (after === undefined) {
							return rows(children.slice(0, 100), { hasMore: true, nextCursor: "last-child" });
						}
						return release ? rows(children.slice(100)) : undefined;
					},
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(page.queryRequests("readings")).toHaveLength(2);
					}),
				);
				expect(body.queryByRole("button", { name: /^Delete measurement from/ })).toBeNull();
				release = true;
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("button", { name: /^Delete measurement from/ })).toBeTruthy();
					}),
				);
				fireEvent.click(body.getByRole("button", { name: /^Delete measurement from/ }));
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("alertdialog")).toBeTruthy()),
				);
				expect(body.getByRole("alertdialog").textContent).toContain("101 readings");
				fireEvent.click(
					within(body.getByRole("alertdialog")).getByRole("button", { name: "Delete measurement" }),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>(
							objectContaining({
								input: { entryId: "large-entry" },
								type: "background-operation-request",
							}),
						),
					),
				);
				expect(cursors).toEqual([undefined]);
			}),
		testTimeout,
	);

	it.live(
		"loads older readings using the next cursor and hides the button at the end",
		() =>
			Effect.gen(function* () {
				const cursors: Array<string | undefined> = [];
				const { page, answerPending } = openPage(metrics, {
					readingsOnly: true,
					readingsPage: (after) => {
						cursors.push(after);
						return {
							...rows([
								reading(
									after === undefined ? "new" : "old",
									"weight",
									"Weight",
									75,
									daysAgo(after === undefined ? 2 : 10),
								),
							]),
							pageInfo: {
								limit: 100,
								hasMore: after === undefined,
								nextCursor: after === undefined ? "older" : null,
							},
						};
					},
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("button", { name: "Show more readings" })).toBeTruthy();
					}),
				);
				fireEvent.click(body.getByRole("button", { name: "Show more readings" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(text(body.getByRole("region", { name: "Readings" }))).toContain("2 readings");
						expect(body.queryByRole("button", { name: "Show more readings" })).toBeNull();
					}),
				);
				expect(cursors).toEqual([undefined, "older"]);
				expect(
					bindTestRequest(page.queryRequests("entries").at(-1)?.request).queries.entries?.output,
				).toMatchObject({ pagination: { after: "older" } });
			}),
		testTimeout,
	);
	it.live(
		"shows tiles for metrics logged in range, a chart, the metric list and the grouped log",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage();
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("group", { name: "Pinned metrics" })).toBeTruthy();
						expect(
							body.getByRole("region", { name: "Readings" }).querySelector("table"),
						).not.toBeNull();
					}),
				);
				const chart = body.getByRole("region", { name: "Metric chart" });
				const metricList = body.getByRole("region", { name: "All metrics" });
				const log = body.getByRole("region", { name: "Readings" });
				expect(page.container?.querySelector("h1")?.textContent).toBe("Measurements");
				const pinned = body.getByRole("group", { name: "Pinned metrics" });
				const tiles = within(pinned).getAllByRole("button");
				expect(tiles.map((tile) => text(tile))).toEqual<unknown>([
					stringContaining("Weight"),
					stringContaining("Waist"),
				]);
				expect(text(tiles[0] ?? null)).toContain("73.6 kg");
				expect(text(tiles[1] ?? null)).toContain("last");
				expect(text(pinned)).toContain("Star one more metric below to pin it here");
				expect(within(chart).getByRole("heading").textContent).toBe("Weight (kg)");
				expect(within(metricList).getAllByRole("row")).toHaveLength(4);

				fireEvent.click(within(metricList).getByRole("button", { name: "Waist" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(within(chart).getByRole("heading").textContent).toBe("Waist (cm)")),
				);

				fireEvent.click(within(metricList).getByRole("button", { name: "Sugar level" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(text(chart)).toContain("No Sugar level readings in the last 12 months."),
					),
				);

				expect(text(log)).toContain("2 readings");
				fireEvent.click(within(log).getByRole("button", { name: "+1" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(text(log)).toContain("Sugar level130 mg/dL")),
				);
			}),
		testTimeout,
	);

	it.live.each([
		{
			pro: false,
			range: "1M",
			chart: "No Sugar level readings in the last 30 days.",
			ranges: [
				{ name: "1M", disabled: false },
				{ disabled: true, name: "3M · Pro" },
				{ disabled: true, name: "1Y · Pro" },
				{ disabled: true, name: "All · Pro" },
			],
		},
		{
			pro: true,
			range: "1Y",
			chart: "No Sugar level readings in the last 12 months.",
			ranges: [
				{ name: "1M", disabled: false },
				{ name: "3M", disabled: false },
				{ name: "1Y", disabled: false },
				{ name: "All", disabled: false },
			],
		},
	] as const)(
		"opens on $range when Pro is $pro, with metrics, pins and trends",
		({ pro, range, chart, ranges }) =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage(metrics, { entitlements: pro ? ["pro"] : [] });
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("group", { name: "Pinned metrics" })).toBeTruthy();
						expect(
							body.getByRole("region", { name: "Readings" }).querySelector("table"),
						).not.toBeNull();
					}),
				);
				const rangeControl = body.getByRole("radiogroup", { name: "Time range" });
				expect(
					within(rangeControl)
						.getAllByRole("radio")
						.map((radio) => ({
							name: radio.getAttribute("aria-label"),
							disabled: radio.hasAttribute("disabled"),
						})),
				).toEqual<unknown>(ranges);
				expect(
					within(rangeControl).getByRole("radio", { checked: true }).getAttribute("aria-label"),
				).toBe(range);
				expect(
					text(
						within(body.getByRole("group", { name: "Pinned metrics" })).getAllByRole("button")[0] ??
							null,
					),
				).toContain("73.6 kg");
				expect(body.getByRole("button", { name: "Pin Weight" }).getAttribute("aria-pressed")).toBe(
					"true",
				);
				const metricList = body.getByRole("region", { name: "All metrics" });
				fireEvent.click(within(metricList).getByRole("button", { name: "Sugar level" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(text(body.getByRole("region", { name: "Metric chart" }))).toContain(chart),
					),
				);
				expect(body.queryByText(/Couldn't load/)).toBeNull();
				expect(text(body.getByRole("region", { name: "Readings" }))).toContain("2 readings");
				expect(page.queryRequests("entries")).not.toHaveLength(0);
				for (const request of page.queryRequests("entries")) {
					expect(request.request.arguments ?? {}).toEqual({});
				}
				if (!pro) {
					const requests = page.queryRequests().length;
					fireEvent.click(within(rangeControl).getByRole("radio", { name: "All · Pro" }));
					answerPending();
					expect(page.queryRequests()).toHaveLength(requests);
					expect(
						within(rangeControl).getByRole("radio", { checked: true }).getAttribute("aria-label"),
					).toBe("1M");
				}
			}),
		testTimeout,
	);

	it.live(
		"rechecks Pro when a range is refused and falls back to the last 30 days",
		() =>
			Effect.gen(function* () {
				const { page, answerPending, revokeEntitlements } = openPage();
				const body = within(document.body);
				const checkedRange = () =>
					within(body.getByRole("radiogroup", { name: "Time range" }))
						.getByRole("radio", { checked: true })
						.getAttribute("aria-label");
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("region", { name: "Metric chart" })).toBeTruthy();
					}),
				);
				expect(checkedRange()).toBe("1Y");
				const accountRequests = () =>
					page.clientMessages().filter(({ type }) => type === "account-request");
				const before = accountRequests().length;
				revokeEntitlements();
				fireEvent.click(body.getByRole("radio", { name: "3M" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(checkedRange()).toBe("1M");
						expect(body.getByRole("region", { name: "Metric chart" })).toBeTruthy();
					}),
				);
				expect(accountRequests().length).toBeGreaterThan(before);
				expect(body.getByRole("radio", { name: "3M · Pro" }).hasAttribute("disabled")).toBe(true);
				expect(body.queryByText(/Couldn't load/)).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"pins and unpins metrics and blocks pinning beyond the limit",
		() =>
			Effect.gen(function* () {
				let storedMetrics = rows([...metrics.items, summary("hip", "Hip", "cm", 95, daysAgo(400))]);
				const { page, answerPending } = openPage(metrics, { metricsPage: () => storedMetrics });
				const body = within(document.body);
				const pinButton = (name: string) => body.getByRole("button", { name: `Pin ${name}` });
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(pinButton("Weight").getAttribute("aria-pressed")).toBe("true");
					}),
				);
				expect(pinButton("Sugar level").getAttribute("aria-pressed")).toBe("false");
				const requests = () =>
					page.clientMessages().filter(({ type }) => type === "operation-request");
				fireEvent.click(pinButton("Sugar level"));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(1)));
				const [pinRequest] = requests();
				assert(pinRequest?.type === "operation-request");
				expect(pinRequest).toMatchObject({
					packageId: PLUGIN_PACKAGE_ID,
					operationSlug: "measurement-metric-pin",
					input: { pinned: true, metricId: "sugar" },
				});
				storedMetrics = rows([
					summary("weight", "Weight", "kg", 73.6, daysAgo(2), daysAgo(30)),
					summary("waist", "Waist", "cm", 82, daysAgo(100), daysAgo(20)),
					summary("sugar", "Sugar level", "mg/dL", 130, daysAgo(400), daysAgo(0)),
					summary("hip", "Hip", "cm", 95, daysAgo(400)),
				]);
				page.send({
					outcome: "success",
					value: { pinned: true },
					type: "operation-result",
					committed: { events: [] },
					requestId: pinRequest.requestId,
				});
				const pinned = () => body.getByRole("group", { name: "Pinned metrics" });
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(
							within(pinned())
								.getAllByRole("button")
								.map((tile) => text(tile)),
						).toEqual<unknown>([
							stringContaining("Weight"),
							stringContaining("Waist"),
							stringContaining("Sugar level"),
						]);
					}),
				);
				expect(text(pinned())).not.toContain("Star");
				expect(pinButton("Hip").getAttribute("disabled")).not.toBeNull();
				expect(pinButton("Weight").getAttribute("disabled")).toBeNull();
				fireEvent.click(pinButton("Weight"));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(2)));
				expect(requests()[1]).toMatchObject({
					operationSlug: "measurement-metric-pin",
					input: { pinned: false, metricId: "weight" },
				});
			}),
		testTimeout,
	);

	it.live(
		"offers metric creation or import when the user has no metrics",
		() =>
			Effect.gen(function* () {
				const { answerPending } = openPage(rows([]));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(within(document.body).getByText("No measurements yet")).toBeTruthy();
					}),
				);
				expect(within(document.body).getByRole("button", { name: "Log measurement" })).toBeTruthy();
				expect(within(document.body).getByRole("button", { name: "Add metric" })).toBeTruthy();
			}),
		testTimeout,
	);

	it.live(
		"creates a metric from the empty state and refreshes its zero-reading row",
		() =>
			Effect.gen(function* () {
				const clock = yield* Effect.acquireRelease(
					Effect.sync(() => createTestRyotClock()),
					(value) => Effect.promise(() => value.dispose()),
				);
				const now = DateTime.toEpochMillis(yield* DateTime.now);
				yield* Effect.promise(() => clock.setTime(now));
				let storedMetrics = rows([]);
				const { page, answerPending } = openPage(rows([]), {
					bootstrap: clock.bootstrap,
					readingsPage: () => rows([]),
					metricsPage: () => storedMetrics,
				});
				yield* Effect.addFinalizer(() => Effect.sync(() => page.dispose()));
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByText("No measurements yet")).toBeTruthy();
					}),
				);
				const trigger = body.getByRole("button", { name: "Add metric" });
				trigger.focus();
				fireEvent.click(trigger);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("dialog", { name: "Add metric" })).toBeTruthy()),
				);
				const dialog = within(body.getByRole("dialog", { name: "Add metric" }));
				expect(dialog.getByRole("form", { name: "Add metric" }).tagName).toBe("DIV");
				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement).toBe(dialog.getByLabelText("Name"))),
				);
				fireEvent.change(dialog.getByLabelText("Name"), { target: { value: " Weight " } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							dialog.getByLabelText("Unit (optional)").getAttribute("readonly"),
						).not.toBeNull(),
					),
				);
				fireEvent.change(dialog.getByLabelText("Name"), { target: { value: " Blood Pressure " } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(dialog.getByLabelText("Unit (optional)").getAttribute("readonly")).toBeNull(),
					),
				);
				fireEvent.change(dialog.getByLabelText("Unit (optional)"), { target: { value: " mmHg " } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(dialog.getByLabelText("Unit (optional)").getAttribute("value")).toBe(" mmHg "),
					),
				);
				fireEvent.click(dialog.getByRole("button", { name: "Add metric" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						expect(
							page.clientMessages().filter(({ type }) => type === "operation-request"),
						).toHaveLength(1);
						expect(
							dialog.getByRole("button", { name: "Adding…" }).getAttribute("disabled"),
						).not.toBeNull();
					}),
				);
				const request = page.clientMessages().find(({ type }) => type === "operation-request");
				assert(request?.type === "operation-request");
				expect(request).toMatchObject({
					packageId: PLUGIN_PACKAGE_ID,
					operationSlug: "measurement-metric-create",
					input: { unit: "mmHg", name: "Blood Pressure" },
				});
				storedMetrics = rows([
					{
						unit: "mmHg",
						firstAt: null,
						latestAt: null,
						pinnedAt: null,
						id: "new-metric",
						latestValue: null,
						key: "blood_pressure",
						name: "Blood Pressure",
					},
				]);
				page.send({
					value: {},
					outcome: "success",
					type: "operation-result",
					committed: { events: [] },
					requestId: request.requestId,
				});
				page.send({ type: "page-refresh" });
				yield* waitForMessagePortMacrotask;
				yield* Effect.promise(() => clock.advance(250));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.queryByRole("dialog")).toBeNull();
						expect(body.getByRole("button", { name: "Blood Pressure" })).toBeTruthy();
					}),
				);
				expect(text(body.getByRole("region", { name: "All metrics" }))).toContain("0 readings");
				expect(text(body.getByRole("region", { name: "All metrics" }))).toContain("—");
				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement === trigger).toBe(true)),
				);
			}),
		testTimeout,
	);

	it.live(
		"retries the logger metrics query and opens metric creation when none exist",
		() =>
			Effect.gen(function* () {
				let fail = true;
				const { page, answerPending } = openPage(rows([]), {
					loggerOnly: true,
					metricsPage: () => (fail ? null : rows([])),
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByText("Loading measurements…")).toBeTruthy()),
				);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByText("Couldn't load your measurements.")).toBeTruthy();
					}),
				);
				const trigger = body.getByRole("button", { name: "Log measurement" });
				expect(trigger.hasAttribute("disabled")).toBe(true);
				fail = false;
				fireEvent.click(body.getByRole("button", { name: "Try again" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(trigger.hasAttribute("disabled")).toBe(false);
					}),
				);
				fireEvent.click(trigger);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("dialog", { name: "Add metric" })).toBeTruthy()),
				);
				expect(page.queryRequests("metrics")).toHaveLength(2);
			}),
		testTimeout,
	);

	it.live(
		"deletes every reading in a log row after confirmation and refreshes the log",
		() =>
			Effect.gen(function* () {
				let storedReadings = logRows;
				const { page, answerPending } = openPage(metrics, {
					readingsOnly: true,
					readingsPage: () => storedReadings,
				});
				const body = within(document.body);
				const rowLabel = `Delete measurement from ${formatDate(testFormatters, "dayMonth", readingsAt, TimeZone.make("UTC"))} ${formatDate(testFormatters, "time", readingsAt, TimeZone.make("UTC"))}`;
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getAllByRole("button", { name: /^Delete measurement from/ })).toHaveLength(
							2,
						);
					}),
				);
				fireEvent.click(body.getByRole("button", { name: rowLabel }));
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("alertdialog")).toBeTruthy()),
				);
				const dialog = within(body.getByRole("alertdialog"));
				expect(text(body.getByRole("alertdialog"))).toContain("The 2 readings taken on");
				const requests = () =>
					page.clientMessages().filter(({ type }) => type === "background-operation-request");
				fireEvent.click(dialog.getByRole("button", { name: "Delete measurement" }));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(1)));
				const [failed] = requests();
				assert(failed?.type === "background-operation-request");
				expect(failed).toMatchObject({
					input: { entryId: "r1" },
					packageId: PLUGIN_PACKAGE_ID,
					operationSlug: "measurement-reading-delete",
					label: { key: "client.measurements.deleted" },
				});
				page.send({
					outcome: "failure",
					reason: "operation-failed",
					requestId: failed.requestId,
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("Couldn't delete")),
				);
				fireEvent.click(dialog.getByRole("button", { name: "Delete measurement" }));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(2)));
				const retried = requests()[1];
				assert(retried?.type === "background-operation-request");
				expect(retried.idempotencyKey).not.toBe(failed.idempotencyKey);
				page.send({
					outcome: "success",
					submissionId: "submission-1",
					requestId: retried.requestId,
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull()),
				);
				storedReadings = rows([reading("r3", "weight", "Weight", 73.1, daysAgo(5))]);
				page.send({ type: "page-refresh" });
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.queryByRole("alertdialog")).toBeNull();
						expect(body.getAllByRole("button", { name: /^Delete measurement from/ })).toHaveLength(
							1,
						);
					}),
				);
				expect(body.queryByRole("button", { name: rowLabel })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"loads every metric page and guards against duplicates beyond the first 100",
		() =>
			Effect.gen(function* () {
				const allMetrics = Array.from({ length: 101 }, (_, index) => ({
					unit: null,
					firstAt: null,
					latestAt: null,
					pinnedAt: null,
					latestValue: null,
					id: `metric-${index}`,
					key: `metric_${index}`,
					name: `Metric ${index}`,
				}));
				const cursors: Array<string | undefined> = [];
				const { page, answerPending } = openPage(rows(allMetrics), {
					metricsPage: (after) => {
						cursors.push(after);
						return after === undefined
							? rows(allMetrics.slice(0, 100), { hasMore: true, nextCursor: "metrics-2" })
							: rows(allMetrics.slice(100));
					},
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(
						() => {
							answerPending();
							expect(
								within(body.getByRole("region", { name: "All metrics" })).getAllByRole("row"),
							).toHaveLength(102);
						},
						{ timeout: testTimeout },
					),
				);
				expect(cursors).toEqual([undefined, "metrics-2"]);
				fireEvent.click(body.getByRole("button", { name: "Add metric" }));
				yield* Effect.promise(() => waitFor(() => expect(body.getByRole("dialog")).toBeTruthy()));
				const dialog = within(body.getByRole("dialog"));
				fireEvent.change(dialog.getByLabelText("Name"), { target: { value: " Metric 100 " } });
				fireEvent.focusOut(dialog.getByLabelText("Name"));
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("already exists")),
				);
				expect(
					dialog.getByRole("button", { name: "Add metric" }).getAttribute("disabled"),
				).not.toBeNull();
				expect(page.clientMessages().filter(({ type }) => type === "operation-request")).toEqual(
					[],
				);
			}),
		testTimeout,
	);

	it.live(
		"retains the form on save failure and allows retrying",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage();
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("region", { name: "All metrics" })).toBeTruthy();
					}),
				);
				fireEvent.click(body.getByRole("button", { name: "Add metric" }));
				yield* Effect.promise(() => waitFor(() => expect(body.getByRole("dialog")).toBeTruthy()));
				const dialog = within(body.getByRole("dialog"));
				fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "!!!" } });
				fireEvent.click(dialog.getByRole("button", { name: "Add metric" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("Enter a name")),
				);
				expect(page.clientMessages().filter(({ type }) => type === "operation-request")).toEqual(
					[],
				);
				fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Mood" } });
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByLabelText("Name").getAttribute("value")).toBe("Mood")),
				);
				fireEvent.keyDown(dialog.getByLabelText("Name"), { key: "Enter" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							page.clientMessages().filter(({ type }) => type === "operation-request"),
						).toHaveLength(1),
					),
				);
				const request = page.clientMessages().find(({ type }) => type === "operation-request");
				assert(request?.type === "operation-request");
				page.send({
					outcome: "failure",
					type: "operation-result",
					reason: "operation-failed",
					requestId: request.requestId,
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByRole("alert").textContent).toContain("Couldn't add")),
				);
				expect(dialog.getByLabelText("Name").getAttribute("value")).toBe("Mood");
				fireEvent.click(dialog.getByRole("button", { name: "Add metric" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							page.clientMessages().filter(({ type }) => type === "operation-request"),
						).toHaveLength(2),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"preserves loaded readings on a later-page error and retries without repeating rows",
		() =>
			Effect.gen(function* () {
				let failOlder = true;
				const { answerPending } = openPage(metrics, {
					readingsOnly: true,
					readingsPage: (after) => {
						if (after === "older" && failOlder) {
							return null;
						}
						return after === undefined
							? rows([reading("new", "weight", "Weight", 75, "2026-10-28T12:00:00.000Z")], {
									hasMore: true,
									nextCursor: "older",
								})
							: rows([reading("old", "weight", "Weight", 74, "2026-10-20T12:00:00.000Z")]);
					},
				});
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("button", { name: "Show more readings" })).toBeTruthy();
					}),
				);
				fireEvent.click(body.getByRole("button", { name: "Show more readings" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByText("Couldn't load more readings.")).toBeTruthy();
					}),
				);
				expect(text(body.getByRole("region", { name: "Readings" }))).toContain("1+ reading");
				failOlder = false;
				fireEvent.click(
					within(body.getByRole("region", { name: "Readings" })).getByRole("button", {
						name: "Try again",
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(text(body.getByRole("region", { name: "Readings" }))).toContain("2 readings");
						expect(body.queryByText("Couldn't load more readings.")).toBeNull();
					}),
				);
				expect(
					within(body.getByRole("region", { name: "Readings" })).getAllByRole("row"),
				).toHaveLength(4);
			}),
		testTimeout,
	);

	it.live(
		"fails malformed metric pagination instead of repeating the first page",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage(rows([], { hasMore: true, nextCursor: null }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(
							within(document.body).getByText("Couldn't load your measurements."),
						).toBeTruthy();
					}),
				);
				expect(page.queryRequests("metrics")).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"logs entered values, including zero, at one time and keeps the form on failure",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage(metrics, { loggerOnly: true });
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(
							body.getByRole("button", { name: "Log measurement" }).hasAttribute("disabled"),
						).toBe(false);
					}),
				);
				const trigger = body.getByRole("button", { name: "Log measurement" });
				trigger.focus();
				fireEvent.click(trigger);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("dialog", { name: "Log measurement" })).toBeTruthy()),
				);
				const dialog = within(body.getByRole("dialog", { name: "Log measurement" }));
				expect(dialog.getByLabelText("Weight (kg)").getAttribute("value")).toBe("");
				expect(dialog.getByLabelText("Waist (cm)").getAttribute("value")).toBe("");
				expect(dialog.queryByLabelText("Sugar level (mg/dL)")).toBeNull();
				const requests = () =>
					page.clientMessages().filter(({ type }) => type === "background-operation-request");
				fireEvent.click(dialog.getByRole("button", { name: "Save" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(dialog.getByRole("alert").textContent).toBe("Enter at least one value."),
					),
				);
				fireEvent.change(dialog.getByLabelText("Weight (kg)"), { target: { value: "heavy" } });
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("Enter a number.")),
				);
				fireEvent.change(dialog.getByLabelText("Weight (kg)"), { target: { value: " 0 " } });
				fireEvent.click(dialog.getByRole("button", { name: "Remove Waist" }));
				fireEvent.click(dialog.getByRole("combobox", { name: /^Add metric value/ }));
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("option", { name: "Sugar level" })).toBeTruthy()),
				);
				const option = body.getByRole("option", { name: "Sugar level" });
				fireEvent.pointerDown(option, { pointerType: "mouse" });
				fireEvent.click(option);
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByLabelText("Sugar level (mg/dL)")).toBeTruthy()),
				);
				fireEvent.change(dialog.getByLabelText("Sugar level (mg/dL)"), {
					target: { value: "121.5" },
				});
				fireEvent.change(dialog.getByLabelText("Date and time"), {
					target: { value: "2026-05-01T07:30" },
				});
				fireEvent.change(dialog.getByLabelText("Comment (optional)"), {
					target: { value: " Fasted " },
				});
				expect(requests()).toEqual([]);
				fireEvent.click(dialog.getByRole("button", { name: "Save" }));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(1)));
				const [failed] = requests();
				assert(failed?.type === "background-operation-request");
				expect(failed).toMatchObject({
					packageId: PLUGIN_PACKAGE_ID,
					operationSlug: "measurement-reading-log",
					label: { key: "client.measurements.logged", params: { names: "Weight and Sugar level" } },
					input: {
						comment: "Fasted",
						occurredAt: loggedAt,
						values: [
							{ value: 0, metricId: "weight" },
							{ value: 121.5, metricId: "sugar" },
						],
					},
				});
				page.send({
					outcome: "failure",
					reason: "transport",
					requestId: failed.requestId,
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(text(dialog.getByRole("form"))).toContain(
							"Couldn't save the measurement. Try again.",
						),
					),
				);
				expect(dialog.getByLabelText("Weight (kg)").getAttribute("value")).toBe(" 0 ");
				const metricQueries = page.queryRequests("metrics").length;
				fireEvent.click(dialog.getByRole("button", { name: "Save" }));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(2)));
				const retried = requests()[1];
				assert(retried?.type === "background-operation-request");
				expect(retried.idempotencyKey).not.toBe(failed.idempotencyKey);
				expect(retried.input).toMatchObject({
					comment: "Fasted",
					occurredAt: loggedAt,
					submissionId: retried.idempotencyKey,
				});
				page.send({
					outcome: "success",
					submissionId: "submission-1",
					requestId: retried.requestId,
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() => waitFor(() => expect(body.queryByRole("dialog")).toBeNull()));
				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement === trigger).toBe(true)),
				);
				page.send({ type: "page-refresh" });
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.queryByRole("dialog")).toBeNull();
						expect(page.queryRequests("metrics").length).toBeGreaterThan(metricQueries);
					}),
				);
			}),
		testTimeout,
	);

	it.live(
		"cancels unsent input and closes once the shell accepts the save",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage(metrics, { loggerOnly: true });
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(
							body.getByRole("button", { name: "Log measurement" }).hasAttribute("disabled"),
						).toBe(false);
					}),
				);
				const trigger = body.getByRole("button", { name: "Log measurement" });
				const requests = () =>
					page.clientMessages().filter(({ type }) => type === "background-operation-request");
				fireEvent.click(trigger);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("dialog", { name: "Log measurement" })).toBeTruthy()),
				);
				let dialog = within(body.getByRole("dialog", { name: "Log measurement" }));
				fireEvent.change(dialog.getByLabelText("Weight (kg)"), { target: { value: "72" } });
				fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
				yield* Effect.promise(() => waitFor(() => expect(body.queryByRole("dialog")).toBeNull()));
				expect(requests()).toEqual([]);
				fireEvent.click(trigger);
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("dialog", { name: "Log measurement" })).toBeTruthy()),
				);
				dialog = within(body.getByRole("dialog", { name: "Log measurement" }));
				expect(dialog.getByLabelText("Weight (kg)").getAttribute("value")).toBe("");
				fireEvent.change(dialog.getByLabelText("Weight (kg)"), { target: { value: "0" } });
				fireEvent.change(dialog.getByLabelText("Waist (cm)"), { target: { value: "80" } });
				fireEvent.click(dialog.getByRole("button", { name: "Save" }));
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(1)));
				const first = requests()[0];
				assert(first?.type === "background-operation-request");
				expect(first.label).toEqual({
					key: "client.measurements.logged",
					params: { names: "Weight and Waist" },
				});
				expect(dialog.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
				page.send({
					outcome: "success",
					requestId: first.requestId,
					submissionId: "submission-1",
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.queryByRole("dialog")).toBeNull();
					}),
				);
			}),
		testTimeout,
	);

	it.live(
		"edits a log row by updating, adding, and clearing values at its original time",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage();
				const body = within(document.body);
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(body.getByRole("region", { name: "All metrics" })).toBeTruthy();
					}),
				);
				const log = within(body.getByRole("region", { name: "Readings" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						answerPending();
						expect(log.getAllByRole("button", { name: /^Edit measurement from/ })).toHaveLength(2);
					}),
				);
				fireEvent.click(
					log.getAllByRole("button", { name: /^Edit measurement from/ })[0] ?? document.body,
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(body.getByRole("dialog", { name: "Edit measurement" })).toBeTruthy(),
					),
				);
				const dialog = within(body.getByRole("dialog", { name: "Edit measurement" }));
				expect(dialog.getByLabelText("Weight (kg)").getAttribute("value")).toBe("73.6");
				expect(dialog.getByLabelText("Sugar level (mg/dL)").getAttribute("value")).toBe("130");
				expect(dialog.queryByLabelText("Waist (cm)")).toBeNull();
				fireEvent.change(dialog.getByLabelText("Weight (kg)"), { target: { value: "0" } });
				fireEvent.change(dialog.getByLabelText("Sugar level (mg/dL)"), { target: { value: "" } });
				fireEvent.click(dialog.getByRole("combobox", { name: /^Add metric value/ }));
				yield* Effect.promise(() =>
					waitFor(() => expect(body.getByRole("option", { name: "Waist" })).toBeTruthy()),
				);
				const option = body.getByRole("option", { name: "Waist" });
				fireEvent.pointerDown(option, { pointerType: "mouse" });
				fireEvent.click(option);
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.getByLabelText("Waist (cm)")).toBeTruthy()),
				);
				fireEvent.change(dialog.getByLabelText("Waist (cm)"), { target: { value: "80" } });
				fireEvent.click(dialog.getByRole("button", { name: "Save" }));
				const requests = () =>
					page.clientMessages().filter(({ type }) => type === "background-operation-request");
				yield* Effect.promise(() => waitFor(() => expect(requests()).toHaveLength(1)));
				const [request] = requests();
				assert(request?.type === "background-operation-request");
				expect(request).toMatchObject({
					packageId: PLUGIN_PACKAGE_ID,
					operationSlug: "measurement-reading-update",
					input: {
						comment: "",
						entryId: "r1",
						occurredAt: readingsAt,
						values: [
							{ value: 0, metricId: "weight" },
							{ value: 80, metricId: "waist" },
						],
					},
				});
				page.send({
					outcome: "success",
					submissionId: "submission-1",
					requestId: request.requestId,
					type: "background-operation-accepted",
				});
				yield* Effect.promise(() => waitFor(() => expect(body.queryByRole("dialog")).toBeNull()));
			}),
		testTimeout,
	);
});
