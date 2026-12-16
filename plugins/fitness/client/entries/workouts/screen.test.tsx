import { afterEach, describe, expect } from "bun:test";

import type {
	AggregateResult,
	RowsResult,
	RyotQLResult,
} from "@ryot-io/contract/modules/ryotql/language";
import { testFormatters } from "@ryot-io/kernel-messages/testing";
import {
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { encodeFilterParam } from "@ryot-io/ryotql-recipes/filters";
import { assert } from "@ryot-io/testing/assert";
import { chooseMenuItem } from "@ryot-io/testing/menus";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { preferenceSettings } from "../../../tests/client/draft-fixtures";
import { requiresMissingEntitlement } from "../../../tests/client/entitlement-gate";
import { fitnessCatalogs } from "../../../tests/client/test-text";
import { bindWorkoutRequest } from "../../../tests/workout-recipes.test-support";
import WorkoutsPage from "./screen";

const serialize = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

afterEach(disposePluginBridges);
const HOUR_MS = 3600000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();

const rows = (items: RowsResult["items"], nextCursor: null | string = null): RowsResult => ({
	items,
	type: "rows" as const,
	pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
});
const aggregate = (items: readonly Record<string, number>[]): AggregateResult => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const processingPoll = (queries: Record<string, unknown>) =>
	Object.keys(queries).join() === "processing";
const totals = { workouts: 1, timedWorkouts: 1, activeDuration: 3600 };

const listSet = (exerciseId: string, exerciseName: string, exerciseOrder: number) => ({
	reps: 5,
	exerciseId,
	oneRm: null,
	weight: 100,
	setOrder: 0,
	exerciseName,
	exerciseOrder,
	duration: null,
	distance: null,
	personalBests: null,
	id: `${exerciseId}-set`,
	exerciseKind: "reps_and_weight",
});

const listWorkout = (entityId: string, name: string, startedAt: string) => ({
	name,
	entityId,
	startedAt,
	setCount: 2,
	volume: 1000,
	muscleCount: 2,
	exerciseCount: 2,
	personalBests: 1,
	template: rows([]),
	endedAt: startedAt,
	processing: "ready",
	activeDuration: 3600,
	repeatedFromId: "prior",
	previousTemplateWorkoutId: null,
	comparisons: rows([{ id: "prior", volume: 800, startedAt: hoursAgo(24 * 7) }]),
	sets: rows([listSet("squat", "Back Squat", 0), listSet("press", "Leg Press", 1)]),
	muscles: rows([
		{ sets: 1, id: "quadriceps", name: "Quadriceps" },
		{ sets: 0.5, id: "glutes", name: "Glutes" },
	]),
});
type Queries = ReturnType<typeof bindWorkoutRequest>["queries"];
type Answers = {
	readonly pro?: boolean;
	readonly total?: number;
	readonly deferProcessing?: boolean;
	readonly processingPending?: boolean;
	readonly projectionPending?: boolean;
	readonly ids?: (after: string | undefined) => ReturnType<typeof rows>;
	readonly list?: (after: string | undefined) => ReturnType<typeof rows>;
};

const respond = (queries: Queries, answers: Answers) => {
	if (processingPoll(queries)) {
		return { processing: aggregate([{ failed: 0, pending: answers.processingPending ? 1 : 0 }]) };
	}
	const ids = queries["workoutIds"];
	if (ids?.output.type === "rows") {
		return { workoutIds: answers.ids?.(ids.output.pagination.after) ?? rows([{ entityId: "w1" }]) };
	}
	const list = queries["workouts"];
	if (list?.output.type === "rows" && list.output.include !== undefined) {
		return {
			workouts:
				answers.list?.(list.output.pagination.after) ??
				rows([
					{
						...listWorkout("w1", "Legs", hoursAgo(1)),
						processing: answers.projectionPending ? "pending" : "ready",
					},
				]),
		};
	}

	if ("total" in queries) {
		return { total: aggregate([{ workouts: answers.total ?? 0 }]) };
	}
	return Object.fromEntries(
		Object.keys(queries).map((key): [string, RyotQLResult] => {
			if (key === "processing") {
				return [key, aggregate([{ failed: 0, pending: answers.projectionPending ? 1 : 0 }])];
			}
			if (key === "latestRecord") {
				return [key, rows([])];
			}
			if (key === "workouts" || key === "dayWorkouts") {
				return [key, aggregate([])];
			}
			if (key === "sets" || key === "daySets") {
				return [key, aggregate([])];
			}
			return [key, aggregate([key.endsWith("Sets") ? { volume: 1000, personalBests: 1 } : totals])];
		}),
	);
};

const openPage = (answers: Answers = {}, search = "") => {
	const entitlements = answers.pro === true ? (["pro"] as const) : [];
	const page = mountPluginPage(WorkoutsPage, {
		entitlements,
		catalogs: fitnessCatalogs,
		location: routeLocation("/v/all-workouts", search),
		userPreferences: { weekStart: 1, ratingScale: "hundred", timeZone: TimeZone.make("UTC") },
		page: {
			...savedViewPageContext({
				settings: {},
				rendererName: "workouts",
				savedViewId: "all-workouts",
				dataSources: { queries: {} },
				view: { icon: "dumbbell", name: "Workouts" },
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
	const answerPending = () => {
		for (const request of page.clientMessages()) {
			if (request.type === "user-settings-request" && !answered.has(request.requestId)) {
				answered.add(request.requestId);
				page.send({
					outcome: "success",
					settings: preferenceSettings,
					type: "user-settings-result",
					requestId: request.requestId,
				});
			}
		}
		for (const request of page.queryRequests()) {
			if (!answered.has(request.requestId)) {
				if (
					answers.deferProcessing &&
					processingPoll(bindWorkoutRequest(request.request).queries)
				) {
					continue;
				}
				answered.add(request.requestId);
				page.replyQuery(
					request.requestId,
					requiresMissingEntitlement(request.request, entitlements)
						? { outcome: "failure", reason: "entitlement-required" }
						: {
								outcome: "success",
								response: { data: respond(bindWorkoutRequest(request.request).queries, answers) },
							},
				);
			}
		}
	};
	return { page, answerPending };
};

const exerciseFilter = `?filters=${encodeFilterParam({
	value: 3,
	operator: "gte",
	field: "exerciseCount",
})}`;

const body = within(document.body);
const settle = (check: () => void) =>
	Effect.promise(() =>
		waitFor(() => {
			answerCurrent();
			check();
		}),
	);
let answerCurrent = () => {};

const changeMembersRequest = (page: ReturnType<typeof openPage>["page"]) =>
	Effect.promise(() =>
		waitFor(() => {
			answerCurrent();
			const found = page
				.clientMessages()
				.findLast(({ type }) => type === "change-collection-members-screen");
			assert(found?.type === "change-collection-members-screen");
			return found;
		}),
	);

describe("all workouts page", () => {
	it.live(
		"shows workout values while that workout's projections are pending",
		() =>
			Effect.gen(function* () {
				answerCurrent = openPage({ projectionPending: true }).answerPending;
				yield* settle(() => {
					const card = body.getByRole("article", { name: "Legs" });
					expect(card.textContent).toContain("100 kg × 5");
					expect(card.textContent).toContain("1,000 kg");
					expect(card.textContent).toContain("1 PR");
				});
			}),
		testTimeout,
	);
	it.live(
		"shows one processing note and keeps values while workout processing is pending",
		() =>
			Effect.gen(function* () {
				answerCurrent = openPage({ processingPending: true }).answerPending;
				const note = "Totals are updating and may change.";
				yield* settle(() => {
					const card = body.getByRole("article", { name: "Legs" });
					expect(card.textContent).not.toContain(note);
					expect(card.textContent).toContain("1 PR");
					expect(card.textContent).toContain("1,000 kg");
					expect(body.getAllByText(note)).toHaveLength(1);
				});
				for (const label of ["List view", "Table view"]) {
					fireEvent.click(body.getByRole("radio", { name: label }));
					yield* settle(() => {
						expect(body.getAllByText(note)).toHaveLength(1);
						expect(body.getAllByText(/1,000 kg/).length).toBeGreaterThan(0);
					});
				}
			}),
		testTimeout,
	);

	it.live(
		"shows values without a note while the processing check is unanswered",
		() =>
			Effect.gen(function* () {
				const answers = { deferProcessing: true };
				answerCurrent = openPage(answers).answerPending;
				yield* settle(() => {
					const card = body.getByRole("article", { name: "Legs" });
					expect(card.textContent).toContain("1,000 kg");
					expect(card.textContent).toContain("1 PR");
					expect(body.queryByText(/calculated results/)).toBeNull();
				});
			}),
		testTimeout,
	);

	it.live(
		"groups workouts into weeks with a summary, muscles, best sets and comparisons",
		() =>
			Effect.gen(function* () {
				answerCurrent = openPage().answerPending;
				yield* settle(() => {
					const card = body.getByRole("article", { name: "Legs" });
					expect(card.textContent).toContain("Repeated from");
					expect(card.textContent).toContain("↑ 25% volume");
					expect(card.textContent).toContain("100 kg × 5");
					expect(card.textContent).toContain("Quadriceps and Glutes");
					expect(body.getByRole("region", { name: "Summary" }).textContent).toContain("Workouts");
				});
			}),
		testTimeout,
	);

	it.live.each([
		{
			pro: false,
			periods: [
				{ name: "7D", disabled: false },
				{ name: "1M", disabled: false },
				{ disabled: true, name: "3M · Pro" },
				{ disabled: true, name: "1Y · Pro" },
			],
		},
		{
			pro: true,
			periods: [
				{ name: "7D", disabled: false },
				{ name: "1M", disabled: false },
				{ name: "3M", disabled: false },
				{ name: "1Y", disabled: false },
			],
		},
	] as const)(
		"offers summary periods by entitlement when Pro is $pro",
		({ pro, periods }) =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage({ pro });
				answerCurrent = answerPending;
				const summary = () => within(body.getByRole("region", { name: "Summary" }));
				const period = () => summary().getByRole("radiogroup", { name: "Summary period" });
				yield* settle(() => expect(summary().getByText("Workouts")).toBeTruthy());
				expect(
					within(period())
						.getAllByRole("radio")
						.map((radio) => ({
							name: radio.getAttribute("aria-label"),
							disabled: radio.hasAttribute("disabled"),
						})),
				).toEqual<unknown>(periods);
				fireEvent.click(within(period()).getByRole("radio", { name: pro ? "1Y" : "1Y · Pro" }));
				yield* settle(() =>
					expect(
						within(period()).getByRole("radio", { checked: true }).getAttribute("aria-label"),
					).toBe(pro ? "1Y" : "1M"),
				);
				expect(body.queryByText(/Couldn't load/)).toBeNull();
				expect(
					page
						.queryRequests()
						.some((request) => request.request.arguments?.["range"] === "rolling-365"),
				).toBe(pro);
			}),
		testTimeout,
	);

	it.live(
		"counts every workout on request and loads earlier pages with the next cursor",
		() =>
			Effect.gen(function* () {
				const cursors: Array<string | undefined> = [];
				answerCurrent = openPage({
					total: 42,
					list: (after) => {
						cursors.push(after);
						return after === undefined
							? rows([listWorkout("w1", "Legs", hoursAgo(1))], "older")
							: rows([listWorkout("w2", "Pull", hoursAgo(24 * 21))]);
					},
				}).answerPending;
				yield* settle(() => expect(body.getByRole("button", { name: "Count all" })).toBeTruthy());
				fireEvent.click(body.getByRole("button", { name: "Count all" }));
				yield* settle(() => expect(body.getByText("1 of 42 workouts")).toBeTruthy());
				fireEvent.click(body.getByRole("button", { name: "Load more results" }));
				yield* settle(() => {
					expect(body.getByRole("link", { name: "Pull" })).toBeTruthy();
					expect(body.queryByRole("button", { name: "Load more results" })).toBeNull();
				});
				expect(cursors).toEqual([undefined, "older"]);
			}),
		testTimeout,
	);

	it.live(
		"stores the chosen layout and the normalized search in the page search",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage();
				answerCurrent = answerPending;
				yield* settle(() => expect(body.getByRole("link", { name: "Legs" })).toBeTruthy());
				fireEvent.click(body.getByRole("radio", { name: "Table view" }));
				fireEvent.change(body.getByRole("searchbox", { name: "Search Workouts" }), {
					target: { value: "  leg   day " },
				});
				yield* settle(() =>
					expect(
						page
							.clientMessages()
							.flatMap((message) => (message.type === "page-search" ? [message.update] : [])),
					).toEqual([{ layout: "table" }, { sort: null, filters: null, search: "leg day" }]),
				);
			}),
		testTimeout,
	);

	it.live(
		"shows the table layout and expands list rows into every exercise",
		() =>
			Effect.gen(function* () {
				answerCurrent = openPage({}, "?layout=table").answerPending;
				yield* settle(() =>
					expect(body.getAllByRole("columnheader").map(({ textContent }) => textContent)).toEqual([
						"Date",
						"Workout",
						"Muscles",
						"Duration",
						"Exercises",
						"Sets",
						"Volume",
						"PRs",
					]),
				);
				disposePluginBridges();
				answerCurrent = openPage({}, "?layout=list").answerPending;
				yield* settle(() => expect(body.getByRole("button", { name: "Expand Legs" })).toBeTruthy());
				fireEvent.click(body.getByRole("button", { name: "Expand Legs" }));
				yield* settle(() =>
					expect(body.getAllByRole("row").map(({ textContent }) => textContent)).toEqual([
						"ExerciseSetsBest set",
						"Back Squat1100 kg × 5",
						"Leg Press1100 kg × 5",
						`Repeated from ${formatDate(testFormatters, "dayMonth", hoursAgo(24 * 7), TimeZone.make("UTC"))}↑ 25% volume`,
					]),
				);
			}),
		testTimeout,
	);

	it.live(
		"invites the first workout when there are none",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage({ list: () => rows([]) });
				answerCurrent = answerPending;
				yield* settle(() => expect(body.getByText("Workouts is empty")).toBeTruthy());
				const emptyState = body
					.getByRole("heading", { name: "Workouts is empty" })
					.closest("section");
				assert(emptyState instanceof HTMLElement);
				fireEvent.click(within(emptyState).getByRole("button", { name: "Start workout" }));
				yield* settle(() =>
					expect(page.clientMessages().some(({ type }) => type === "navigate")).toBe(true),
				);
			}),
		testTimeout,
	);

	it.live(
		"shows the active filter count and chip and narrows the list, count and week queries",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage({ total: 4 }, exerciseFilter);
				answerCurrent = answerPending;
				yield* settle(() => {
					expect(body.getByRole("button", { name: "Filters, 1 active filter" })).toBeTruthy();
					expect(body.getByRole("group", { name: "Active filters" }).textContent).toContain(
						"Exercise count",
					);
					expect(body.getByRole("link", { name: "Legs" })).toBeTruthy();
				});
				const queried = (name: string) =>
					Effect.forEach(
						page
							.queryRequests()
							.filter(
								({ request: executionRequest }) =>
									name in bindWorkoutRequest(executionRequest).queries,
							),
						({ request: executionRequest }) =>
							Effect.map(serialize(bindWorkoutRequest(executionRequest).queries[name]), (text) =>
								text.includes("browseWorkoutTotals"),
							),
					);
				expect((yield* queried("workouts")).some(Boolean)).toBe(true);
				expect((yield* queried("sets")).every(Boolean)).toBe(true);
			}),
		testTimeout,
	);

	it.live(
		"offers to clear the filters when none match",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage({ list: () => rows([]) }, exerciseFilter);
				answerCurrent = answerPending;
				yield* settle(() => expect(body.getByText("No matches in Workouts")).toBeTruthy());
				expect(body.queryByText("Workouts is empty")).toBeNull();
				fireEvent.click(body.getByRole("button", { name: "Clear filters" }));
				yield* settle(() =>
					expect(
						page
							.clientMessages()
							.flatMap((message) => (message.type === "page-search" ? [message.update] : [])),
					).toEqual([{ sort: null, search: null, filters: null }]),
				);
			}),
		testTimeout,
	);
	it.live(
		"adds selected workouts to a collection through the kernel members screen",
		() =>
			Effect.gen(function* () {
				const { page, answerPending } = openPage();
				answerCurrent = answerPending;
				yield* settle(() =>
					expect(body.getByRole("button", { name: "More actions" })).toBeTruthy(),
				);
				yield* chooseMenuItem("More actions", "Select");
				fireEvent.click(body.getByRole("checkbox", { name: "Select Legs" }));
				expect(body.getByRole("region", { name: "Selection" }).textContent).toContain("1 selected");
				fireEvent.click(body.getByRole("button", { name: "Add to collection" }));
				const change = yield* changeMembersRequest(page);
				expect(change).toMatchObject({ kind: "add", entityIds: ["w1"] });
				page.send({
					outcome: "success",
					value: { kind: "changed" },
					requestId: change.requestId,
					type: "change-collection-members-screen-result",
				});
				yield* settle(() => expect(body.queryByRole("region", { name: "Selection" })).toBeNull());
			}),
		testTimeout,
	);

	it.live(
		"resolves every matching workout except excluded ones through the ids query",
		() =>
			Effect.gen(function* () {
				const cursors: Array<string | undefined> = [];
				const { page, answerPending } = openPage({
					total: 3,
					list: (after) =>
						after === undefined
							? rows([listWorkout("w1", "Legs", hoursAgo(1))], "older")
							: rows([]),
					ids: (after) => {
						cursors.push(after);
						return after === undefined
							? rows([{ entityId: "w1" }, { entityId: "w2" }], "more")
							: rows([{ entityId: "w3" }]);
					},
				});
				answerCurrent = answerPending;
				yield* settle(() =>
					expect(body.getByRole("button", { name: "More actions" })).toBeTruthy(),
				);
				yield* chooseMenuItem("More actions", "Select");
				fireEvent.click(body.getByRole("button", { name: "Select all matching" }));
				yield* settle(() =>
					expect(body.getByRole("region", { name: "Selection" }).textContent).toContain(
						"3 selected",
					),
				);
				fireEvent.click(body.getByRole("checkbox", { name: "Select Legs" }));
				yield* settle(() =>
					expect(body.getByRole("region", { name: "Selection" }).textContent).toContain(
						"2 selected",
					),
				);
				fireEvent.click(body.getByRole("button", { name: "Add to collection" }));
				const change = yield* changeMembersRequest(page);
				expect(change).toMatchObject({ kind: "add", entityIds: ["w2", "w3"] });
				expect(cursors).toEqual([undefined, "more"]);
			}),
		testTimeout,
	);
});
