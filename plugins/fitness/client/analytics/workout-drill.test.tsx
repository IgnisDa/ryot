import { afterEach, describe, expect } from "bun:test";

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
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, type ComponentType } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { fitnessCatalogs } from "../../tests/client/test-text";
import type { AnalyticsScope, WorkoutDrillRequest } from "./reporting-model";
import { AnalyticsWorkoutDrill } from "./workout-drill";

afterEach(disposePluginBridges);

const selection = {
	grouping: "day",
	comparison: "none",
	range: { kind: "custom", endDate: "2026-09-03", startDate: "2026-09-01" },
} as const;

const scope: AnalyticsScope = {
	selection,
	timeZone: TimeZone.make("America/New_York"),
	reference: { kind: "local", pluginId: PluginId.make("fitness-owner") },
};

const request: WorkoutDrillRequest = {
	selection,
	title: "Upper back",
	periodCaption: "Sep 1 – 3, 2026",
	filter: { kind: "targets", id: "target-upper-back" },
};

const documentText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const itemAt = <Item,>(items: readonly Item[], index: number): Item => {
	const item = items[index];
	if (item === undefined) {
		throw new Error(`Expected an item at index ${index}`);
	}
	return item;
};

const workoutsResponse = (
	nextCursor: null | string,
	items: readonly Record<string, unknown>[],
) => ({
	data: {
		workouts: {
			items,
			type: "rows" as const,
			pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
		},
	},
});

const workoutRow = (
	id: string,
	name: string,
	startedAt: string,
	activeDuration: null | number,
) => ({ id, name, startedAt, activeDuration });

const mountPage = (clock: ReturnType<typeof createTestRyotClock>, Component: ComponentType) =>
	mountPluginPage(Component, {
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

const preferences = { energyUnit: "kcal", unitSystem: "metric" } as const;

describe("Fitness analytics workout drill", () => {
	it.live(
		"uses the captured owner, filter, and selection and displays only canonical workout fields",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountPage(clock, () => (
					<AnalyticsWorkoutDrill
						scope={scope}
						compact={false}
						request={request}
						onClose={() => {}}
						preferences={preferences}
					/>
				));
				try {
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workouts")).toHaveLength(1)),
					);
					const query = itemAt(page.queryRequests("workouts"), 0);
					const queryDocument = yield* documentText(bindTestRequest(query.request));
					expect(queryDocument).toContain("fitness-owner");
					expect(query.request.arguments).toMatchObject({ customStartDate: "2026-09-01" });
					expect(query.request.arguments).toMatchObject({ customEndDate: "2026-09-03" });
					expect(queryDocument).toContain("target-upper-back");
					page.replyQuery(query.requestId, {
						outcome: "success",
						response: workoutsResponse(null, [
							workoutRow("workout/morning", "Morning session", "2026-09-02T01:30:00.000Z", null),
							workoutRow("workout/evening", "Evening session", "2026-09-02T22:00:00.000Z", 0),
						]),
					});
					const table = yield* Effect.promise(() =>
						waitFor(() => screen.getByRole("table", { name: "Contributing workouts" })),
					);
					const morning = within(table).getByRole("row", { name: /Morning session/ });
					const evening = within(table).getByRole("row", { name: /Evening session/ });
					expect(within(morning).getByText(/^Sep 1, 2026(?:,| at)\s9:30\sPM$/u)).toBeDefined();
					expect(within(morning).getByText("Unknown")).toBeDefined();
					expect(within(evening).getByText("0s")).toBeDefined();
					expect(within(table).queryByRole("columnheader", { name: "Sets" })).toBeNull();
					expect(within(table).queryByRole("columnheader", { name: "Volume" })).toBeNull();
					expect(within(table).queryByRole("columnheader", { name: /personal best/i })).toBeNull();
					expect(screen.getByRole("heading", { name: "Upper back" })).toBeDefined();
					expect(screen.getByText("Sep 1 – 3, 2026")).toBeDefined();
					expect(screen.getByText("2 workouts")).toBeDefined();
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"retries a failed append without dropping the loaded workout rows",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountPage(clock, () => (
					<AnalyticsWorkoutDrill
						scope={scope}
						compact={false}
						request={request}
						onClose={() => {}}
						preferences={preferences}
					/>
				));
				try {
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workouts")).toHaveLength(1)),
					);
					page.replyQuery(itemAt(page.queryRequests("workouts"), 0).requestId, {
						outcome: "success",
						response: workoutsResponse("workout-cursor", [
							workoutRow("workout-kept", "Kept workout", "2026-09-02T01:30:00.000Z", 600),
						]),
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByText("Kept workout")).toBeDefined()),
					);
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Show more workouts" }));
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workouts")).toHaveLength(2)),
					);
					const append = itemAt(page.queryRequests("workouts"), 1);
					expect(yield* documentText(bindTestRequest(append.request))).toContain("workout-cursor");
					page.replyQuery(append.requestId, { outcome: "failure", reason: "query-failed" });
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByText("Couldn't load more workouts.")).toBeDefined()),
					);
					expect(screen.getByText("Kept workout")).toBeDefined();
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Try again" }));
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workouts")).toHaveLength(3)),
					);
					const retry = itemAt(page.queryRequests("workouts"), 2);
					expect(yield* documentText(bindTestRequest(retry.request))).toContain("workout-cursor");
					page.replyQuery(retry.requestId, {
						outcome: "success",
						response: workoutsResponse(null, [
							workoutRow("workout-next", "Next workout", "2026-09-03T01:30:00.000Z", 0),
						]),
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByText("Next workout")).toBeDefined()),
					);
					expect(screen.getByText("Kept workout")).toBeDefined();
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);
});
