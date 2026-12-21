import { afterEach, describe, expect } from "bun:test";

import { usePeriodCaption } from "@ryot-io/plugin-client-sdk/plugin";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import type { ReportingSelection } from "@ryot-io/plugin-kit/schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { fitnessCatalogs } from "../../tests/client/test-text";
import { analyticsSummaryQuery } from "./queries";

afterEach(disposePluginBridges);

const aggregate = (item: Record<string, null | number>) => ({
	items: [item],
	type: "aggregate" as const,
});
const response = {
	data: {
		entries: aggregate({ entries: 0 }),
		readings: aggregate({ readings: 0 }),
		processing: aggregate({ failed: 0, pending: 0 }),
		workouts: aggregate({
			workouts: 0,
			activeDays: 0,
			calories: null,
			timedWorkouts: 0,
			calorieWorkouts: 0,
			activeDuration: null,
		}),
		sets: aggregate({
			sets: 0,
			volume: null,
			distance: null,
			personalBests: 0,
			repetitions: null,
			plannedRest: null,
			setDuration: null,
			personalBestSets: 0,
		}),
	},
};

const mountSummary = (
	clock: ReturnType<typeof createTestRyotClock>,
	selection: ReportingSelection,
) => {
	function Probe() {
		const periodCaption = usePeriodCaption();
		const query = useRyotQuery(analyticsSummaryQuery, {
			selection,
			timeZone: TimeZone.make("America/New_York"),
			reference: { kind: "local", pluginId: PluginId.make("fitness-owner") },
		});
		let status = "Loading";
		if (query.data !== undefined) {
			status = query.data.previous === null ? "No comparison" : "Comparison ready";
		}
		return (
			<>
				<button onClick={query.refetch}>Refresh</button>
				<output>{status}</output>
				<output aria-label="Resolved comparison">
					{query.data === undefined ? "" : periodCaption(query.data.reporting.resolved.previous)}
				</output>
			</>
		);
	}
	return mountPluginPage(Probe, {
		catalogs: fitnessCatalogs,
		bootstrap: clock.bootstrap,
		location: routeLocation("/v/analytics"),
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
					name: "Fitness",
					pluginId: "fitness-owner",
					packageId: PLUGIN_PACKAGE_ID,
				}),
			],
		},
	});
};

describe("fitness analytics section queries", () => {
	it.live(
		"omits the comparison query for all-time and disabled comparisons",
		() =>
			Effect.gen(function* () {
				for (const selection of [
					{ grouping: "auto", range: { kind: "all-time" }, comparison: "previous-period" },
					{ grouping: "day", comparison: "none", range: { days: 7, kind: "rolling" } },
				] as const) {
					const clock = createTestRyotClock();
					const page = mountSummary(clock, selection);
					try {
						yield* Effect.promise(() =>
							waitFor(() => expect(page.queryRequests()).toHaveLength(1)),
						);
						for (const request of page.queryRequests()) {
							page.replyQuery(request.requestId, { response, outcome: "success" });
						}
						yield* Effect.promise(() =>
							waitFor(() => expect(screen.getByText("No comparison")).toBeDefined()),
						);
						expect(page.queryRequests()).toHaveLength(1);
					} finally {
						page.dispose();
						yield* Effect.promise(() => clock.dispose());
					}
				}
			}),
		testTimeout,
	);
});
