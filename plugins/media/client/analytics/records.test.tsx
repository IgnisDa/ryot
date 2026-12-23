import { afterEach, describe, expect } from "bun:test";

import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { servedEventName, servedTypeName } from "../../tests/client/served-names";
import { mediaMessages } from "../../tests/client/test-support";
import type { AnalyticsInput, MediaAnalyticsRecord, RecordsDrillRequest } from "./model";
import { MediaAnalyticsRecords } from "./records";

afterEach(disposePluginBridges);

const input: AnalyticsInput = {
	timeZone: TimeZone.make("America/New_York"),
	reference: { kind: "local", pluginId: PluginId.make("media-owner") },
	selection: {
		grouping: "day",
		comparison: "previous-period",
		range: { days: 30, kind: "rolling" },
	},
};
const selectedPeriod = {
	grouping: "day",
	comparison: "none",
	range: { kind: "custom", endDate: "2026-09-07", startDate: "2026-09-01" },
} as const;
const request: RecordsDrillRequest = {
	hour: 1,
	activeOnly: true,
	title: "Captured title",
	selection: selectedPeriod,
	entityId: "title/record-source",
	periodCaption: "Sep 1 – 7, 2026",
	mediaType: { slug: "book", label: "Book" },
};
const contribution = (
	attribution: MediaAnalyticsRecord["contribution"]["attribution"],
): MediaAnalyticsRecord["contribution"] => ({
	attribution,
	titleCompletions: 1,
	episodeCompletions: 0,
	activeObservation: true,
});
const recordRow = (
	id: string,
	name: string,
	options: {
		readonly mediaType?: string;
		readonly eventType?: string;
		readonly occurredAt?: string;
		readonly facts?: MediaAnalyticsRecord["facts"];
		readonly contribution: MediaAnalyticsRecord["contribution"];
	},
): MediaAnalyticsRecord => ({
	id,
	name,
	orderKey: id,
	restriction: null,
	facts: options.facts ?? {},
	entityId: "title/record-source",
	contribution: options.contribution,
	mediaType: options.mediaType ?? "book",
	eventType: options.eventType ?? "progress",
	label: servedTypeName(options.mediaType ?? "book"),
	occurredAt: options.occurredAt ?? "2026-09-04T14:00:00Z",
	eventLabel: servedEventName(options.eventType ?? "progress"),
	orderCreatedAt: options.occurredAt ?? "2026-09-04T14:00:00Z",
});
const recordsResponse = (items: readonly MediaAnalyticsRecord[]) => ({
	data: {
		records: {
			items,
			type: "rows" as const,
			pageInfo: { limit: 100, hasMore: false, nextCursor: null },
		},
	},
});
const mountRecords = (clock: ReturnType<typeof createTestRyotClock>) =>
	mountPluginPage(
		() => <MediaAnalyticsRecords input={input} request={request} onClose={() => {}} />,
		{
			bootstrap: clock.bootstrap,
			catalogs: [mediaMessages("media-owner")],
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
				contributors: [
					pluginContributor({
						name: "Media",
						pluginId: "media-owner",
						packageId: PLUGIN_PACKAGE_ID,
					}),
				],
			},
		},
	);
const firstRecordsRequest = (page: ReturnType<typeof mountRecords>) =>
	waitFor(() => {
		const [queryRequest] = page.queryRequests("records");
		if (queryRequest === undefined) {
			throw new Error("Expected a records request");
		}
		return queryRequest;
	});

describe("Media analytics records drill", () => {
	it.live(
		"pins the requested entity, filters, period and timezone while retaining source order for tied records",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountRecords(clock);
				try {
					const firstRequest = yield* Effect.promise(() => firstRecordsRequest(page));
					expect(firstRequest.request.arguments).toMatchObject({
						hour: 1,
						activeOnly: true,
						mediaType: "book",
					});
					const firstQuery = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
						bindTestRequest(firstRequest.request, {
							reportingTimeZone: "America/New_York",
							now: DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-08T12:00:00Z")),
						}),
					);
					expect(firstQuery).toContain("title/record-source");
					expect(firstQuery).toContain("America/New_York");
					expect(firstQuery).toContain("localHour");
					expect(firstQuery).toContain("2026-09-01");
					expect(firstQuery).toContain("2026-09-07");
					const tiedDate = contribution({ kind: "date", value: "2026-09-04" });
					page.replyQuery(firstRequest.requestId, {
						outcome: "success",
						response: recordsResponse([
							recordRow("record-001", "Zulu tied event", { contribution: tiedDate }),
							recordRow("record-002", "Alpha tied event", { contribution: tiedDate }),
						]),
					});
					const table = yield* Effect.promise(() =>
						screen.findByRole("table", { name: "Media analytics records" }),
					);
					const initialOrder = within(table)
						.getAllByRole("row")
						.slice(1)
						.map((row) => row.querySelector("td")?.textContent);
					expect(initialOrder).toEqual(["Zulu tied event", "Alpha tied event"]);
					const firstRecord = within(table).getByRole("row", { name: /Zulu tied event/ });
					expect(within(firstRecord).getByText("Sep 4, 2026")).toBeDefined();
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"distinguishes zero source facts from fractional contributions and preserves date attribution",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountRecords(clock);
				try {
					const firstRequest = yield* Effect.promise(() => firstRecordsRequest(page));
					page.replyQuery(firstRequest.requestId, {
						outcome: "success",
						response: recordsResponse([
							recordRow("item-event", "Independent episode item", {
								mediaType: "show-episode",
								eventType: "item-complete",
								facts: {
									timeSpent: 0,
									progressPages: 0,
									completionKey: "source/independent-item",
									position: { position: 12, unit: "episodes" },
								},
								contribution: {
									...contribution({ kind: "date", value: "2026-09-04" }),
									titleCompletions: 0,
									episodeCompletions: 1,
									pages: {
										missing: true,
										recorded: 0.25,
										estimated: 1.75,
										supersededEstimate: false,
									},
								},
							}),
							recordRow("unknown-event", "Unknown date source", {
								contribution: contribution({ kind: "unknown" }),
							}),
							recordRow("instant-event", "Instant date source", {
								occurredAt: "2026-09-04T02:30:00Z",
								contribution: contribution({ kind: "instant", value: "2026-09-04T02:30:00Z" }),
							}),
						]),
					});
					const table = yield* Effect.promise(() =>
						screen.findByRole("table", { name: "Media analytics records" }),
					);
					const itemRow = within(table).getByRole("row", { name: /Independent episode item/ });
					expect(within(itemRow).getByText("0s")).toBeDefined();
					expect(within(itemRow).getByText("0 pages")).toBeDefined();
					expect(within(itemRow).getByText("0.25 recorded, 1.75 estimated")).toBeDefined();
					expect(within(itemRow).getByText("Episode completions:")).toBeDefined();
					expect(within(itemRow).queryByText("Title completions:")).toBeNull();
					const dateRow = within(table).getByRole("row", { name: /Unknown date source/ });
					expect(within(dateRow).getByText("Unknown date")).toBeDefined();
					expect(within(dateRow).queryByText(/^Sep 4, 2026(?:,| at)\s10:00\sAM$/u)).toBeNull();
					const instantRow = within(table).getByRole("row", { name: /Instant date source/ });
					expect(within(instantRow).getByText(/Sep 3, 2026/)).toBeDefined();
					expect(within(instantRow).getByText(/10:30 PM/)).toBeDefined();
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);
});
