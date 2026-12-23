import { afterEach, describe, expect } from "bun:test";

import type { ClientPageContext } from "@ryot-io/plugin-client-contract";
import {
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { PluginId, TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { exerciseOverrideUpdateContract } from "../../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import {
	emptyTotals,
	exerciseDetails,
	exerciseRecord,
	storedEditorDraft,
} from "../../../tests/client/exercise-fixtures";
import { fitnessCatalogs } from "../../../tests/client/test-text";
import { ExerciseDetailsView } from "./screen";

afterEach(disposePluginBridges);

const pluginId = PluginId.make("fitness-owner");
const pageContext: ClientPageContext = {
	view: null,
	settings: {},
	dataSources: null,
	route: { params: {} },
	renderer: { pluginId, kind: "plugin", exportName: "exercise-detail" },
	target: { path: "/", search: "", kind: "plugin-route", packageId: PLUGIN_PACKAGE_ID },
	contributors: [pluginContributor({ pluginId, name: "Fitness", packageId: PLUGIN_PACKAGE_ID })],
};

const renderDetails = (details: ReturnType<typeof exerciseDetails>, storedDraft: null | string) => {
	const page = mountPluginPage(
		() => (
			<ExerciseDetailsView
				compact={false}
				details={details}
				ratingScale="five"
				timeZone={TimeZone.make("UTC")}
				now={Date.parse("2026-10-12T00:00:00.000Z")}
				exercise={details.exercise ?? exerciseRecord()}
			/>
		),
		{
			page: pageContext,
			catalogs: fitnessCatalogs,
			location: routeLocation("/"),
			onClientMessage: (message) => {
				if (message.type === "device-storage-request" && message.action === "get") {
					page.send({
						value: storedDraft,
						outcome: "success",
						requestId: message.requestId,
						type: "device-storage-result",
					});
				}
			},
		},
	);
	return page;
};

const mountedPage = (details: ReturnType<typeof exerciseDetails>, storedDraft: null | string) =>
	Effect.gen(function* () {
		const page = renderDetails(details, storedDraft);
		yield* Effect.promise(() =>
			waitFor(() =>
				expect(page.container?.querySelector("h1")?.textContent).toBe(details.exercise?.name),
			),
		);
		return page;
	});

const mounted = (details: ReturnType<typeof exerciseDetails>, storedDraft: null | string = null) =>
	mountedPage(details, storedDraft).pipe(Effect.map((page) => page.container));

const click = (element: Element) =>
	act(() => {
		fireEvent.click(element);
	});

const openMenu = () => click(screen.getByRole("button", { name: "More exercise actions" }));

const draftWith = (mode: Record<string, unknown>, exerciseId: string) =>
	storedEditorDraft({
		mode,
		occurrences: [
			{
				sets: [],
				notes: [],
				exerciseId,
				images: [],
				videos: [],
				isCollapsed: false,
				clientId: "occurrence-1",
				exerciseKind: "reps_and_weight",
				display: { weightUnit: "kg", distanceUnit: "km", durationUnit: "seconds" },
			},
		],
	});

describe("exercise details view", () => {
	it.live(
		"renders historical sets using their own tracking kind",
		() =>
			Effect.gen(function* () {
				const container = yield* mounted(
					exerciseDetails({
						totals: { ...emptyTotals, sets: 2, sessions: 1 },
						sessions: [
							{
								endedAt: null,
								id: "workout-1",
								name: "Push day",
								startedAt: "2026-10-05T09:00:00.000Z",
								sets: {
									pageInfo: { limit: 100, hasMore: false },
									items: [
										{
											id: "s1",
											reps: 10,
											weight: 40,
											setOrder: 0,
											duration: null,
											distance: null,
											setLot: "warm_up",
											exerciseKind: "reps_and_weight",
										},
										{
											reps: 3,
											id: "s2",
											weight: 80,
											setOrder: 1,
											duration: null,
											distance: null,
											setLot: "failure",
											exerciseKind: "reps",
										},
									],
								},
							},
						],
					}),
				);
				const repsOnlySet = container?.querySelector('[data-set-lot="failure"]')?.textContent;
				expect(repsOnlySet).toContain("3 reps");
				expect(repsOnlySet).not.toContain("80");
			}),
		testTimeout,
	);

	it.live(
		"labels the add button by the active draft mode and ignores finished drafts",
		() =>
			Effect.gen(function* () {
				const labelled = [
					[{}, "Add to current workout"],
					[{ mode: { kind: "template-create" } }, "Add to current template"],
					[
						{ mode: { kind: "historical", entityId: "workout-1", conflictToken: "token" } },
						"Add to workout",
					],
				] as const;
				for (const [overrides, label] of labelled) {
					yield* mounted(exerciseDetails(), yield* storedEditorDraft(overrides));
					yield* Effect.promise(() =>
						waitFor(() => expect(screen.getByRole("button", { name: label })).toBeTruthy()),
					);
					disposePluginBridges();
				}
				yield* mounted(
					exerciseDetails(),
					yield* storedEditorDraft({ endedAt: "2026-10-12T10:00:00.000Z" }),
				);
				yield* Effect.sleep("20 millis");
				expect(screen.queryByRole("button", { name: /^Add to (current|workout)/ })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"shows duration preferences only for duration kinds and retains defaults on rejection",
		() =>
			Effect.gen(function* () {
				yield* mounted(exerciseDetails());
				openMenu();
				click(screen.getByRole("menuitem", { name: "Preferences" }));
				const weightDialog = screen.getByRole("dialog", { name: "Exercise preferences" });
				expect(within(weightDialog).queryByText("Default duration unit")).toBeNull();
				disposePluginBridges();

				const page = yield* mountedPage(
					exerciseDetails({
						exercise: exerciseRecord({
							kind: "duration",
							membershipProperties: { normalRestTime: 30 },
						}),
					}),
					null,
				);
				openMenu();
				click(screen.getByRole("menuitem", { name: "Preferences" }));
				const dialog = screen.getByRole("dialog", { name: "Exercise preferences" });
				expect(within(dialog).getByText("Default duration unit")).toBeTruthy();
				click(within(dialog).getByRole("button", { name: "Save defaults" }));
				const request = yield* Effect.promise(() =>
					waitFor(() => {
						const operation = page
							.clientMessages()
							.find((message) => message.type === "operation-request");
						assert(operation?.type === "operation-request");
						return operation;
					}),
				);
				expect(request.operationSlug).toBe(exerciseOverrideUpdateContract.operationSlug);
				expect(request.input).toEqual({
					exerciseId: "exercise-1",
					overrides: {
						dropRestTime: null,
						normalRestTime: 30,
						warmUpRestTime: null,
						failureRestTime: null,
						defaultDurationUnit: null,
					},
				});
				act(() => {
					page.send({
						outcome: "failure",
						type: "operation-result",
						reason: "operation-rejected",
						requestId: request.requestId,
						message: { namespace: "fitness", key: "rejection.exercise-override.missing-exercise" },
					});
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(within(dialog).getByText("This exercise is unavailable.")).toBeTruthy(),
					),
				);
				expect(within(dialog).getByLabelText("Normal rest (seconds)")).toHaveProperty(
					"value",
					"30",
				);
			}),
		testTimeout,
	);

	it.live(
		"disables merge with the reason when the active draft contains the exercise",
		() =>
			Effect.gen(function* () {
				const custom = exerciseDetails({ exercise: exerciseRecord({ ownership: "own" }) });
				for (const [mode, addLabel, reason] of [
					[
						{ kind: "live" },
						"Add to current workout",
						"Not available while this exercise is in your current workout",
					],
					[
						{ kind: "template-create" },
						"Add to current template",
						"Not available while this exercise is in your current template",
					],
				] as const) {
					yield* mounted(custom, yield* draftWith(mode, "exercise-1"));
					yield* Effect.promise(() =>
						waitFor(() => screen.getByRole("button", { name: addLabel })),
					);
					openMenu();
					const item = screen.getByRole("menuitem", { name: "Merge into…" });
					expect(item.getAttribute("aria-disabled")).toBe("true");
					expect(screen.getByText(reason)).toBeTruthy();
					disposePluginBridges();
				}

				yield* mounted(custom, yield* draftWith({ kind: "live" }, "another-exercise"));
				yield* Effect.promise(() =>
					waitFor(() => screen.getByRole("button", { name: "Add to current workout" })),
				);
				openMenu();
				expect(
					screen.getByRole("menuitem", { name: "Merge into…" }).getAttribute("aria-disabled"),
				).toBeNull();
				expect(screen.queryByText(/Not available while/)).toBeNull();
			}),
		testTimeout,
	);
});

const pickerRows = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "rows" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const pickerExercise = (id: string, name: string) => ({
	id,
	name,
	images: null,
	videos: null,
	instructions: null,
	kind: "reps_and_weight",
	targets: pickerRows([]),
	equipment: pickerRows([]),
	membershipProperties: null,
});

const mountCustomExercise = () => {
	const exercise = exerciseRecord({ id: "custom-1", ownership: "own", name: "My press" });
	const answered = new Set<string>();
	const page = mountPluginPage(
		() => (
			<ExerciseDetailsView
				compact={false}
				exercise={exercise}
				ratingScale="hundred"
				timeZone={TimeZone.make("UTC")}
				details={exerciseDetails({ exercise })}
				now={Date.parse("2026-10-12T00:00:00.000Z")}
			/>
		),
		{
			page: pageContext,
			catalogs: fitnessCatalogs,
			location: routeLocation("/"),
			onClientMessage: (message) => {
				if (message.type === "device-storage-request" && message.action === "get") {
					page.send({
						value: null,
						outcome: "success",
						requestId: message.requestId,
						type: "device-storage-result",
					});
				}
			},
		},
	);
	const answerQueries = () => {
		for (const request of page.queryRequests()) {
			if (!answered.has(request.requestId)) {
				answered.add(request.requestId);
				page.replyQuery(request.requestId, {
					outcome: "success",
					response: {
						data: Object.fromEntries(
							Object.keys(bindTestRequest(request.request).queries).map((key) => [
								key,
								pickerRows(
									key === "exercises"
										? [
												pickerExercise("custom-1", "My press"),
												pickerExercise("global-1", "Bench press"),
											]
										: [],
								),
							]),
						),
					},
				});
			}
		}
	};
	return { page, answerQueries };
};

const confirmMerge = (setup: ReturnType<typeof mountCustomExercise>) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => waitFor(() => screen.getByRole("heading", { name: "My press" })));
		openMenu();
		click(screen.getByRole("menuitem", { name: "Merge into…" }));
		yield* Effect.promise(() =>
			waitFor(() => {
				setup.answerQueries();
				expect(screen.getByRole("radio", { name: "Bench press" })).toBeTruthy();
			}),
		);
		expect(screen.queryByRole("radio", { name: "My press" })).toBeNull();
		click(screen.getByRole("radio", { name: "Bench press" }));
		click(screen.getByRole("button", { name: "Merge into" }));
		const dialog = yield* Effect.promise(() =>
			waitFor(() => screen.getByRole("alertdialog", { name: "Merge exercise?" })),
		);
		expect(dialog.textContent).toContain(
			"Merge My press into Bench press? Its history, notes and collection memberships move to Bench press. My press is removed from your library.",
		);
		click(within(dialog).getByRole("button", { name: "Merge" }));
		const request = yield* Effect.promise(() =>
			waitFor(() => {
				const operation = setup.page
					.clientMessages()
					.find((message) => message.type === "operation-request");
				assert(operation?.type === "operation-request");
				return operation;
			}),
		);
		expect(request.operationSlug).toBe("exercise-merge");
		expect(request.input).toEqual({ mergeFrom: "custom-1", mergeInto: "global-1" });
		return request;
	});

describe("exercise merge", () => {
	it.live(
		"shows a status message and stays on the exercise when the merge is refused",
		() =>
			Effect.gen(function* () {
				const setup = mountCustomExercise();
				const request = yield* confirmMerge(setup);
				act(() => {
					setup.page.send({
						outcome: "failure",
						type: "operation-result",
						reason: "operation-rejected",
						requestId: request.requestId,
						message: { namespace: "fitness", key: "rejection.exercise-merge.kind-mismatch" },
					});
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByText(
								"Exercises can only be merged into an exercise tracked the same way.",
							),
						).toBeTruthy(),
					),
				);
				expect(screen.queryByRole("alertdialog", { name: "Merge exercise?" })).toBeNull();
				expect(setup.page.clientMessages().some(({ type }) => type === "navigate")).toBe(false);
			}),
		testTimeout,
	);
});
