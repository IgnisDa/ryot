import { afterEach, describe, expect } from "bun:test";

import type {
	AggregateResult,
	RowsResult,
	RyotQLResult,
} from "@ryot-io/contract/modules/ryotql/language";
import type { ClientPageContext } from "@ryot-io/plugin-client-contract";
import {
	createTestRyotClock,
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
} from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { preferenceSettings } from "../../../tests/client/draft-fixtures";
import { requiresMissingEntitlement } from "../../../tests/client/entitlement-gate";
import { storedEditorDraft } from "../../../tests/client/exercise-fixtures";
import { fitnessCatalogs } from "../../../tests/client/test-text";
import FitnessNextWorkoutSection from "../home-sections/next-workout";
import FitnessHomePage from "./screen";

afterEach(disposePluginBridges);

const pluginId = PluginId.make("fitness-owner");
const pageContext: ClientPageContext = {
	view: null,
	settings: {},
	dataSources: null,
	route: { params: {} },
	renderer: { pluginId, kind: "plugin", exportName: "fitness-home" },
	target: { path: "/", search: "", kind: "plugin-route", packageId: PLUGIN_PACKAGE_ID },
	contributors: [pluginContributor({ pluginId, name: "Fitness", packageId: PLUGIN_PACKAGE_ID })],
};
const HOUR_MS = 3600000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();

const rows = (items: RowsResult["items"]): RowsResult => ({
	items,
	type: "rows" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const aggregate = (items: AggregateResult["items"]): AggregateResult => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const dayTotals = {
	volume: 0,
	workouts: 1,
	personalBests: 0,
	timedWorkouts: 1,
	activeDuration: 3600,
};

const latestWorkout = {
	setCount: 21,
	volume: 24600,
	entityId: "w1",
	muscleCount: 0,
	name: "Legs - 2",
	exerciseCount: 7,
	personalBests: 1,
	muscles: rows([]),
	template: rows([]),
	processing: "ready",
	activeDuration: 5220,
	repeatedFromId: null,
	comparisons: rows([]),
	endedAt: hoursAgo(46),
	startedAt: hoursAgo(48),
	previousTemplateWorkoutId: null,
	sets: rows([
		{
			reps: 5,
			id: "s1",
			oneRm: null,
			setOrder: 0,
			weight: 100,
			duration: null,
			distance: null,
			exerciseOrder: 0,
			exerciseId: "squat",
			personalBests: null,
			exerciseName: "Back Squat",
			exerciseKind: "reps_and_weight",
		},
	]),
};

const pinnedMetric = {
	unit: "kg",
	id: "weight",
	key: "weight",
	name: "Weight",
	latestValue: 73.6,
	latestAt: hoursAgo(24 * 11),
	firstAt: hoursAgo(24 * 100),
	pinnedAt: hoursAgo(24 * 90),
};

type Scenario = {
	readonly pro?: boolean;
	readonly workouts: boolean;
	readonly templates?: boolean;
	readonly goal?: null | number;
	readonly storedDraft?: string;
	readonly metrics?: readonly Record<string, unknown>[];
};

const respond = (
	queries: Record<string, { readonly output: { readonly type: string } }>,
	scenario: Scenario,
) => {
	const names = Object.keys(queries);
	if (names.includes("recentCount")) {
		return {
			recentCount: aggregate([{ count: 3 }]),
			recent: rows([
				{
					reps: 25,
					id: "pr1",
					weight: 30,
					duration: null,
					distance: null,
					exerciseId: "bench",
					personalBests: ["reps"],
					occurredAt: hoursAgo(72),
					exerciseKind: "reps_and_weight",
					exerciseName: "Dumbbell Bench Press",
				},
			]),
		};
	}
	if (names.includes("activity")) {
		return {
			activity: aggregate([{ id: "chest", weeklySets: 4, lastTrainedAt: hoursAgo(24 * 4) }]),
			targets: rows([
				{ id: "chest", name: "Chest" },
				{ id: "neck", name: "Neck" },
			]),
		};
	}
	if (names.includes("templates")) {
		return {
			templates: rows(
				scenario.templates === false
					? []
					: [
							{
								id: "t1",
								name: "Push",
								exerciseCount: 1,
								restriction: null,
								schemaSlug: "workout-template",
								exercises: [{ exerciseId: "bench" }],
								lastWorkout: rows([
									{ endedAt: null, activeDuration: 3600, startedAt: hoursAgo(24 * 4) },
								]),
							},
						],
			),
		};
	}
	if (names.includes("averages")) {
		return {
			metrics: rows([{ id: "weight" }, { id: "waist" }]),
			averages: aggregate([
				{ count: 1, value: 74, metricId: "weight", at: hoursAgo(24 * 12) },
				{ count: 2, value: 73.6, metricId: "weight", at: hoursAgo(24 * 11) },
			]),
		};
	}
	if (names.includes("metrics")) {
		return { metrics: rows([...(scenario.metrics ?? [])]) };
	}
	if (names.includes("workouts") && queries["workouts"]?.output.type === "rows") {
		return { workouts: rows(scenario.workouts ? [latestWorkout] : []) };
	}
	if (names.includes("exercises")) {
		return {
			exercises: rows([
				{ id: "squat", targets: rows([{ role: "primary", id: "quadriceps", name: "Quadriceps" }]) },
				{ id: "bench", targets: rows([{ id: "chest", name: "Chest", role: "primary" }]) },
			]),
		};
	}
	return Object.fromEntries(
		names.map((key): [string, RyotQLResult] => {
			if (key.startsWith("average")) {
				return [key, aggregate([{ value: 73.6, at: hoursAgo(24) }])];
			}
			if (key === "processing") {
				return [key, aggregate([{ failed: 0, pending: 0 }])];
			}
			if (key === "latestRecord") {
				return [key, rows([])];
			}
			if (key === "daySets") {
				return [key, aggregate([])];
			}
			if (key === "dayWorkouts") {
				return [key, aggregate([{ ...dayTotals, at: new Date().toISOString() }])];
			}
			return [
				key,
				aggregate([
					key.endsWith("Sets") || key === "daySets" ? { volume: 0, personalBests: 0 } : dayTotals,
				]),
			];
		}),
	);
};

const openHome = (
	scenario: Scenario,
	clock?: ReturnType<typeof createTestRyotClock>,
	component = FitnessHomePage,
) => {
	const entitlements = scenario.pro === true ? (["pro"] as const) : [];
	const page = mountPluginPage(component, {
		entitlements,
		page: pageContext,
		catalogs: fitnessCatalogs,
		bootstrap: clock?.bootstrap,
		location: routeLocation("/"),
		userPreferences: { weekStart: 1, ratingScale: "hundred", timeZone: TimeZone.make("UTC") },
	});
	const answered = new Set<string>();
	const answerPending = () => {
		for (const message of page.clientMessages()) {
			if (message.type === "user-settings-request" && !answered.has(message.requestId)) {
				answered.add(message.requestId);
				page.send({
					outcome: "success",
					type: "user-settings-result",
					requestId: message.requestId,
					settings:
						scenario.goal === undefined
							? preferenceSettings
							: { ...preferenceSettings, weeklyWorkoutGoal: scenario.goal },
				});
			}
			if (
				message.type === "device-storage-request" &&
				message.action === "get" &&
				!answered.has(message.requestId)
			) {
				answered.add(message.requestId);
				page.send({
					outcome: "success",
					requestId: message.requestId,
					type: "device-storage-result",
					value: scenario.storedDraft ?? null,
				});
			}
		}
		for (const request of page.queryRequests()) {
			if (!answered.has(request.requestId)) {
				answered.add(request.requestId);
				page.replyQuery(
					request.requestId,
					requiresMissingEntitlement(request.request, entitlements)
						? { outcome: "failure", reason: "entitlement-required" }
						: {
								outcome: "success",
								response: { data: respond(bindTestRequest(request.request).queries, scenario) },
							},
				);
			}
		}
	};
	return { page, answerPending };
};

const body = within(document.body);
let answerCurrent = () => {};
const settle = (assert: () => void) =>
	Effect.promise(() =>
		waitFor(() => {
			answerCurrent();
			assert();
		}),
	);

describe("fitness home", () => {
	it.live(
		"keeps loaded panels visible while foreground refresh uses current rolling windows",
		() =>
			Effect.gen(function* () {
				const clock = createTestRyotClock();
				const now = DateTime.toEpochMillis(yield* DateTime.now);
				yield* Effect.promise(() => clock.setTime(now));
				yield* Effect.gen(function* () {
					const { page, answerPending } = openHome(
						{ goal: 5, workouts: true, metrics: [pinnedMetric] },
						clock,
					);
					answerCurrent = answerPending;
					yield* settle(() => {
						expect(body.getByText("3 sets with personal bests in the last 30 days")).toBeTruthy();
						expect(
							within(body.getByRole("region", { name: "Weekly goal" })).getByText("of 5 workouts"),
						).toBeTruthy();
						expect(
							body.getByText(
								"From logged sets. A set counts 1 toward primary muscles and ½ toward secondary; stabilizers excluded.",
							),
						).toBeTruthy();
					});
					const count = page.queryRequests().length;
					const previous = page
						.queryRequests()
						.findLast((request) => "activity" in bindTestRequest(request.request).queries);
					yield* Effect.promise(() => clock.advance(24 * HOUR_MS));
					page.send({ type: "page-refresh" });
					yield* Effect.promise(() => clock.advance(0));
					yield* Effect.promise(() => clock.advance(250));
					yield* Effect.promise(() =>
						waitFor(() => expect(page.queryRequests().length).toBeGreaterThan(count)),
					);
					expect(
						body.queryByText(/Loading (weekly goal|muscle activity|personal bests|measurements)/),
					).toBeNull();
					expect(body.getByText("3 sets with personal bests in the last 30 days")).toBeTruthy();
					expect(
						within(body.getByRole("region", { name: "Weekly goal" })).getByText("of 5 workouts"),
					).toBeTruthy();
					const refreshed = page
						.queryRequests()
						.slice(count)
						.filter((request) => "activity" in bindTestRequest(request.request).queries);
					expect(refreshed).toHaveLength(1);
					expect(
						bindTestRequest(refreshed[0]?.request, {
							reportingTimeZone: "UTC",
							now: DateTime.toDateUtc(DateTime.makeUnsafe(now + 24 * HOUR_MS)),
						}),
					).not.toEqual(
						bindTestRequest(previous?.request, {
							reportingTimeZone: "UTC",
							now: DateTime.toDateUtc(DateTime.makeUnsafe(now)),
						}),
					);
					answerPending();
					yield* settle(() =>
						expect(body.getByText("3 sets with personal bests in the last 30 days")).toBeTruthy(),
					);
				}).pipe(
					Effect.ensuring(
						Effect.promise(() => {
							disposePluginBridges();
							return clock.dispose();
						}),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"invites a new user to set up, with checklist progress from their data",
		() =>
			Effect.gen(function* () {
				answerCurrent = openHome({
					goal: 4,
					workouts: false,
					metrics: [pinnedMetric],
				}).answerPending;
				yield* settle(() => {
					expect(body.getByRole("heading", { name: "Log your first workout" })).toBeTruthy();
					expect(body.getByText("2 of 4 done")).toBeTruthy();
				});
				expect(body.getByRole("link", { name: "Start your first workout" })).toBeTruthy();
				expect(body.getByRole("link", { name: "Upload CSV for Hevy export" })).toBeTruthy();
				expect(body.queryByRole("region", { name: "Weekly goal" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"shows the launchpad with the week, last workout, templates, muscles and records",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openHome({
					goal: 5,
					workouts: true,
					metrics: [pinnedMetric],
				});
				answerCurrent = answerPending;
				yield* settle(() => {
					expect(
						within(body.getByRole("region", { name: "Weekly goal" })).getByText("of 5 workouts"),
					).toBeTruthy();
					expect(
						within(body.getByRole("region", { name: "Last workout" })).getByText("Legs - 2"),
					).toBeTruthy();
					expect(body.getByRole("link", { name: "Start Push" }).getAttribute("href")).toContain(
						"/templates/t1/start",
					);
					expect(body.getByText("Never")).toBeTruthy();
					expect(body.getByText("4 sets")).toBeTruthy();
					expect(
						within(body.getByRole("region", { name: "Pinned measurements" })).getByText("73.6 kg"),
					).toBeTruthy();
					expect(body.getByText("Most reps · ", { exact: false })).toBeTruthy();
					expect(body.getByText("3 sets with personal bests in the last 30 days")).toBeTruthy();
				});
				expect(body.queryByRole("heading", { name: "Log your first workout" })).toBeNull();
				fireEvent.click(body.getByRole("link", { name: "Edit goal" }));
				yield* settle(() =>
					expect(
						page.clientMessages().filter((message) => message.type === "navigate"),
					).toEqual<unknown>([
						{
							mode: "push",
							type: "navigate",
							target: { kind: "plugin-preferences", packageId: PLUGIN_PACKAGE_ID },
						},
					]),
				);
			}),
		testTimeout,
	);

	it.live.each([{ pro: false }, { pro: true }])(
		"shows pinned measurement values and their 30-day trend when Pro is $pro",
		({ pro }) =>
			Effect.gen(function* () {
				const waist = { ...pinnedMetric, unit: "cm", id: "waist", key: "waist", name: "Waist" };
				const { page, answerPending } = openHome({
					pro,
					workouts: true,
					metrics: [pinnedMetric, { ...waist, latestValue: 80, latestAt: hoursAgo(24 * 60) }],
				});
				answerCurrent = answerPending;
				const pinned = () => within(body.getByRole("region", { name: "Pinned measurements" }));
				yield* settle(() => {
					expect(pinned().getByText("73.6 kg")).toBeTruthy();
					expect(pinned().getByText("80 cm")).toBeTruthy();
					expect(pinned().getByRole("img", { name: "Weight trend" })).toBeTruthy();
				});
				expect(pinned().queryByRole("img", { name: "Waist trend" })).toBeNull();
				expect(body.queryByText(/Couldn't load/)).toBeNull();
				const series = page.queryRequests("averages");
				expect(series).not.toHaveLength(0);
				for (const request of series) {
					expect(request.request.arguments).toMatchObject({ range: "rolling-30" });
				}
			}),
		testTimeout,
	);

	it.live(
		"links to the generic Analytics view from desktop and compact home controls",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openHome({ workouts: true });
				answerCurrent = answerPending;
				const expectedNavigation = {
					mode: "push",
					type: "navigate",
					target: { kind: "saved-view", reference: { kind: "kernel", slug: "analytics" } },
				};

				yield* settle(() =>
					expect(body.getByRole("link", { name: "Analytics" }).getAttribute("href")).toBe(
						"/v/k/analytics",
					),
				);
				fireEvent.click(body.getByRole("link", { name: "Analytics" }));
				yield* settle(() =>
					expect(
						page.clientMessages().filter((message) => message.type === "navigate"),
					).toEqual<unknown>([expectedNavigation]),
				);

				page.navigate(routeLocation("/"), { compact: true });
				yield* settle(() =>
					expect(body.getByRole("link", { name: "Analytics" }).getAttribute("href")).toBe(
						"/v/k/analytics",
					),
				);
				fireEvent.click(body.getByRole("link", { name: "Analytics" }));
				yield* settle(() =>
					expect(
						page.clientMessages().filter((message) => message.type === "navigate"),
					).toEqual<unknown>([expectedNavigation, expectedNavigation]),
				);
			}),
		testTimeout,
	);

	it.live(
		"asks for a weekly goal once a goal is cleared and links to plugin preferences",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openHome({ goal: null, workouts: true });
				answerCurrent = answerPending;
				yield* settle(() => expect(body.getByRole("link", { name: "Choose a goal" })).toBeTruthy());
				fireEvent.click(body.getByRole("link", { name: "Choose a goal" }));
				yield* settle(() =>
					expect(
						page.clientMessages().filter((message) => message.type === "navigate"),
					).toEqual<unknown>([
						{
							mode: "push",
							type: "navigate",
							target: { kind: "plugin-preferences", packageId: PLUGIN_PACKAGE_ID },
						},
					]),
				);
			}),
		testTimeout,
	);

	it.live(
		"offers Resume for a device draft and navigates to the editor",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openHome({
					workouts: true,
					storedDraft: yield* storedEditorDraft({ name: "Push", startedAt: hoursAgo(1) }),
				});
				answerCurrent = answerPending;
				yield* settle(() => {
					const banner = body.getByRole("region", { name: "Workout in progress" });
					expect(within(banner).getByText("Push")).toBeTruthy();
				});
				expect(body.queryByRole("button", { name: "Start empty workout" })).toBeNull();
				fireEvent.click(
					within(body.getByRole("region", { name: "Workout in progress" })).getByRole("button", {
						name: "Resume workout",
					}),
				);
				yield* settle(() =>
					expect(
						page.clientMessages().filter((message) => message.type === "navigate"),
					).toHaveLength(1),
				);
			}),
		testTimeout,
	);
});

const openSection = (scenario: Scenario) => {
	const { answerPending } = openHome(scenario, undefined, FitnessNextWorkoutSection);
	answerCurrent = answerPending;
};

describe("next workout section", () => {
	it.live(
		"suggests the template done least recently",
		() =>
			Effect.gen(function* () {
				openSection({ workouts: true });
				yield* settle(() =>
					expect(body.getByRole("link", { name: "Start Push" }).getAttribute("href")).toContain(
						"/templates/t1/start",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"offers an empty workout before any template exists",
		() =>
			Effect.gen(function* () {
				openSection({ workouts: true, templates: false });
				yield* settle(() =>
					expect(body.getByRole("button", { name: "Start empty workout" })).toBeTruthy(),
				);
			}),
		testTimeout,
	);

	it.live(
		"offers Resume instead while a workout is in progress",
		() =>
			Effect.gen(function* () {
				openSection({
					workouts: true,
					storedDraft: yield* storedEditorDraft({ name: "Legs", startedAt: hoursAgo(1) }),
				});
				yield* settle(() =>
					expect(
						within(body.getByRole("region", { name: "Workout in progress" })).getByText("Legs"),
					).toBeTruthy(),
				);
				expect(body.queryByRole("link", { name: "Start Push" })).toBeNull();
			}),
		testTimeout,
	);
});
