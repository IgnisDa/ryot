import { afterEach, describe, expect } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { AnalyticsSectionProps } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
	waitForMessagePortMacrotask,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { rankingResponse as rankingResultResponse } from "../../../tests/client/analytics-fixtures";
import { fitnessCatalogs } from "../../../tests/client/test-text";
import FitnessAnalyticsSection from "./section";

afterEach(disposePluginBridges);

const preferences = {
	dropRestTime: 0,
	warmUpRestTime: 0,
	muteSounds: false,
	normalRestTime: 60,
	failureRestTime: 0,
	energyUnit: "kcal",
	unitSystem: "metric",
	promptForRestTimer: false,
	startTimerForDurationExercises: true,
} as const;

const scopeFor = (pluginId = "fitness-owner"): AnalyticsSectionProps => ({
	timeZone: TimeZone.make("UTC"),
	reference: { kind: "local", pluginId: PluginId.make(pluginId) },
	selection: { grouping: "day", comparison: "none", range: { days: 7, kind: "rolling" } },
});

function AnalyticsHost() {
	const [scope, setScope] = useState(scopeFor());
	return (
		<>
			<h1>Fitness</h1>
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
			<button type="button" onClick={() => setScope(scopeFor("fitness-other"))}>
				Change owner
			</button>
			<FitnessAnalyticsSection {...scope} />
		</>
	);
}

const mountSection = (clock: ReturnType<typeof createTestRyotClock>) =>
	mountPluginPage(AnalyticsHost, {
		catalogs: fitnessCatalogs,
		bootstrap: clock.bootstrap,
		location: routeLocation("/v/analytics"),
		queryExecution: () => ({ weekStart: 1, now: clock.now(), timeZone: TimeZone.make("UTC") }),
		page: {
			...savedViewPageContext({
				settings: {},
				savedViewId: "analytics",
				rendererName: "analytics",
				view: { name: "Analytics", icon: "chart-column" },
			}),
			contributors: [
				pluginContributor({
					name: "Fitness",
					pluginId: "fitness-owner",
					packageId: PLUGIN_PACKAGE_ID,
				}),
				pluginContributor({
					name: "Other fitness",
					pluginId: "fitness-other",
					packageId: PluginPackageId.make("ryot/other-fitness"),
				}),
			],
		},
	});

const userSettingsRequests = (page: ReturnType<typeof mountSection>) =>
	page
		.clientMessages()
		.filter((message) => message.type === "user-settings-request" && "pluginId" in message);

const waitForSettingsRequest = (page: ReturnType<typeof mountSection>, index = 0) =>
	waitFor(() => {
		expect(userSettingsRequests(page)).toHaveLength(index + 1);
		const request = userSettingsRequests(page)[index];
		assert(request);
		return request;
	});

const replySettings = (
	page: ReturnType<typeof mountSection>,
	requestId: string,
	settings: Record<string, JsonValue>,
) => page.send({ settings, requestId, outcome: "success", type: "user-settings-result" });

const replyFailure = (page: ReturnType<typeof mountSection>, requestId: string) =>
	page.send({ requestId, outcome: "failure", reason: "transport", type: "user-settings-result" });

const queryText = (request: ReturnType<ReturnType<typeof mountSection>["queryRequests"]>[number]) =>
	JSON.stringify(bindTestRequest(request.request));
const standaloneQueries = (page: ReturnType<typeof mountSection>, queryKey: string) =>
	page
		.queryRequests(queryKey)
		.filter((request) => Object.keys(bindTestRequest(request.request).queries).length === 1);
/** Every query but the one that asks whether there is anything to report. */
const analyticsQueries = (page: ReturnType<typeof mountSection>) => {
	const asked = new Set(page.queryRequests("workout").map(({ requestId }) => requestId));
	return page.queryRequests().filter(({ requestId }) => !asked.has(requestId));
};
const waitForTrendRequest = (page: ReturnType<typeof mountSection>, index: number) =>
	waitFor(() => {
		const request = page.queryRequests("workoutTrend")[index];
		assert(request);
		return request;
	});

const targetRankingResponse = {
	data: {
		targets: {
			type: "aggregate" as const,
			pageInfo: { limit: 100, hasMore: false, nextCursor: null },
			items: [
				{
					sets: 3,
					workouts: 1,
					weightedSets: 2,
					id: "target-back",
					name: "Upper back",
					exerciseOccurrences: 2,
				},
			],
		},
	},
};

describe("fitness analytics section", () => {
	it.live(
		"loads the exact owner's settings before analytics and lazily mounts accessible tabs",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				try {
					const settingsRequest = yield* Effect.promise(() => waitForSettingsRequest(page));
					expect(settingsRequest.pluginId).toBe<unknown>("fitness-owner");
					expect(screen.getByRole("status").textContent).toContain("Loading…");
					expect(analyticsQueries(page)).toHaveLength(0);

					replySettings(page, settingsRequest.requestId, preferences);
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workoutTrend").length).toBeGreaterThan(0)),
					);
					expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
					expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Fitness");
					expect(screen.getByRole("tab", { name: "Workouts" }).getAttribute("aria-selected")).toBe(
						"true",
					);
					const panel = screen.getByRole("tabpanel");
					const activeTab = screen.getByRole("tab", { name: "Workouts" });
					expect(panel.getAttribute("aria-labelledby")).toBe(activeTab.id);
					expect(page.queryRequests("targets")).toHaveLength(0);
					expect(standaloneQueries(page, "readings")).toHaveLength(0);
					expect(standaloneQueries(page, "metrics")).toHaveLength(0);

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
						waitFor(() => expect(page.queryRequests("targets").length).toBeGreaterThan(0)),
					);
					expect(standaloneQueries(page, "readings")).toHaveLength(0);
					expect(standaloneQueries(page, "metrics")).toHaveLength(0);

					act(() => {
						fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.getByRole("tab", { name: "Measurements" }).getAttribute("aria-selected"),
							).toBe("true"),
						),
					);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.getByRole("button", { name: "Choose a metric" })).toBeDefined(),
						),
					);
					expect(standaloneQueries(page, "readings")).toHaveLength(0);
					const rankingRequest = page.queryRequests("targets")[0];
					assert(rankingRequest);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								page
									.clientMessages()
									.filter(
										(message) =>
											message.type === "ryotql-cancel" &&
											message.requestId === rankingRequest.requestId,
									),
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

	it.live(
		"offers to start a workout instead of a report while nothing was ever recorded",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				yield* Effect.addFinalizer(() =>
					Effect.promise(() => {
						page.dispose();
						return clock.dispose();
					}),
				);
				const request = yield* Effect.promise(() =>
					waitFor(() => {
						const [asked] = page.queryRequests("workout");
						assert(asked);
						return asked;
					}),
				);
				const none = {
					items: [],
					type: "rows" as const,
					pageInfo: { limit: 1, hasMore: false, nextCursor: null },
				};
				page.replyQuery(request.requestId, {
					outcome: "success",
					response: { data: { workout: none, reading: none } },
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.getByRole("link", { name: "Start workout" })).toBeDefined()),
				);
				expect(screen.queryByRole("tablist")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"retries initial settings failure and blocks query mounting for malformed settings",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				try {
					const first = yield* Effect.promise(() => waitForSettingsRequest(page));
					replyFailure(page, first.requestId);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.getByRole("alert").textContent).toContain(
								"Couldn't load this content.",
							),
						),
					);
					expect(analyticsQueries(page)).toHaveLength(0);

					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Try again" }));
					});
					const retry = yield* Effect.promise(() => waitForSettingsRequest(page, 1));
					replySettings(page, retry.requestId, { ...preferences, unitSystem: "unknown" });
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(screen.getByRole("alert").textContent).toContain(
								"Couldn't load your Fitness settings.",
							),
						),
					);
					expect(analyticsQueries(page)).toHaveLength(0);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"preserves the selected tab across scope changes and resets it on owner change",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				try {
					const firstSettings = yield* Effect.promise(() => waitForSettingsRequest(page));
					replySettings(page, firstSettings.requestId, preferences);
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("workoutTrend").length).toBeGreaterThan(0)),
					);
					const initialTrendCount = page.queryRequests("workoutTrend").length;
					const firstTrendRequest = yield* Effect.promise(() => waitForTrendRequest(page, 0));

					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Change reporting scope" }));
					});
					const nextTrendRequest = yield* Effect.promise(() =>
						waitForTrendRequest(page, initialTrendCount),
					);
					expect(queryText(nextTrendRequest)).not.toBe(queryText(firstTrendRequest));
					expect(screen.getByRole("tab", { name: "Workouts" }).getAttribute("aria-selected")).toBe(
						"true",
					);

					act(() => {
						fireEvent.click(screen.getByRole("tab", { name: "Rankings" }));
					});
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.getByRole("tab", { name: "Rankings" }).getAttribute("aria-selected"),
							).toBe("true"),
						),
					);
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: "Change owner" }));
					});
					const secondSettings = yield* Effect.promise(() => waitForSettingsRequest(page, 1));
					expect(secondSettings.pluginId).toBe<unknown>("fitness-other");
					replySettings(page, secondSettings.requestId, preferences);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								screen.getByRole("tab", { name: "Workouts" }).getAttribute("aria-selected"),
							).toBe("true"),
						),
					);
					yield* Effect.promise(() =>
						waitFor(() => {
							const requests = page.queryRequests("workoutTrend");
							const latest = requests.at(-1);
							assert(latest);
							expect(queryText(latest)).toContain("fitness-other");
						}),
					);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);

	it.live(
		"closes an open drill when its reporting scope changes and ignores its late reply",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const page = mountSection(clock);
				try {
					const settingsRequest = yield* Effect.promise(() => waitForSettingsRequest(page));
					replySettings(page, settingsRequest.requestId, preferences);
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("tablist")).toBeDefined()),
					);
					act(() => {
						fireEvent.click(screen.getByRole("tab", { name: "Rankings" }));
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests("targets")).toHaveLength(1)),
					);
					const rankingRequest = page.queryRequests("targets")[0];
					assert(rankingRequest);
					page.replyQuery(rankingRequest.requestId, {
						outcome: "success",
						response: rankingResultResponse(null, targetRankingResponse.data.targets.items),
					});
					const changeScope = screen.getByRole("button", { name: "Change reporting scope" });
					const triggerName = /^Upper back/;
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("button", { name: triggerName })).toBeDefined()),
					);
					act(() => {
						fireEvent.click(screen.getByRole("button", { name: triggerName }));
					});
					const drillRequest = yield* Effect.promise(() =>
						waitFor(() => {
							const request = page
								.queryRequests("workouts")
								.find((item) => queryText(item).includes("target-back"));
							assert(request);
							return request;
						}),
					);
					expect(screen.getByRole("dialog", { name: /Upper back/ })).toBeDefined();

					act(() => {
						fireEvent.click(changeScope);
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()),
					);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								page
									.clientMessages()
									.filter(
										(message) =>
											message.type === "ryotql-cancel" &&
											message.requestId === drillRequest.requestId,
									),
							).toHaveLength(1),
						),
					);
					page.replyQuery(drillRequest.requestId, {
						outcome: "success",
						response: {
							data: {
								workouts: {
									type: "rows",
									pageInfo: { limit: 100, hasMore: false, nextCursor: null },
									items: [
										{
											activeDuration: null,
											id: "late-drill-workout",
											name: "Late drill workout",
											startedAt: "2026-01-01T00:00:00.000Z",
										},
									],
								},
							},
						},
					});
					yield* waitForMessagePortMacrotask;
					expect(screen.queryByRole("dialog")).toBeNull();
					expect(screen.queryByText("Late drill workout")).toBeNull();
					expect(
						page
							.queryRequests("workouts")
							.filter((request) => queryText(request).includes("target-back")),
					).toHaveLength(1);
				} finally {
					page.dispose();
					yield* Effect.promise(() => clock.dispose());
				}
			}),
		testTimeout,
	);
});
