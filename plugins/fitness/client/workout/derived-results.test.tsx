import { afterEach, describe, expect } from "bun:test";

import {
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import type { ReactNode } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { fitnessCatalogs } from "../../tests/client/test-text";
import {
	workoutComparison,
	workoutDetails,
	workoutExercise,
	workoutSet,
} from "../../tests/client/workout-fixtures";
import { WorkoutDetailsView } from "../entries/workout/screen";
import { WorkoutProcessing } from "../workout-processing";

afterEach(disposePluginBridges);

const mountProcessing = (children: ReactNode) => {
	const page = mountPluginPage(() => <WorkoutProcessing>{children}</WorkoutProcessing>, {
		catalogs: fitnessCatalogs,
		location: routeLocation("/"),
		page: {
			...savedViewPageContext({
				settings: {},
				rendererName: "workouts",
				savedViewId: "all-workouts",
				dataSources: { queries: {} },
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
	const answered = new Set<string>();
	const settle = (status: "ready" | "failed" | "pending", assertion: () => void) =>
		Effect.promise(() =>
			waitFor(() => {
				for (const request of page.queryRequests("processing")) {
					if (!answered.has(request.requestId)) {
						answered.add(request.requestId);
						page.replyQuery(request.requestId, {
							outcome: "success",
							response: {
								data: {
									processing: {
										type: "aggregate",
										items: [
											{
												failed: status === "failed" ? 1 : 0,
												pending: status === "pending" ? 1 : 0,
											},
										],
									},
								},
							},
						});
					}
				}
				const text = document.body.textContent;
				expect(page.queryRequests("processing").length).toBeGreaterThan(0);
				if (status === "ready") {
					expect(text).not.toContain("Values shown may");
				} else {
					expect(text).toContain(
						status === "failed"
							? "Some totals couldn't be updated and may be incomplete."
							: "Totals are updating and may change.",
					);
				}
				assertion();
			}),
		);
	return { page, settle };
};

const recordedWorkout = (recordStatus: "ready" | "failed" | "pending" = "ready") =>
	workoutDetails({
		caloriesBurnt: 0,
		activeDuration: 600,
		exercises: [
			workoutExercise({
				equipment: [{ id: "dumbbell", name: "Retained dumbbell" }],
				targets: [{ id: "biceps", role: "primary", name: "Retained biceps" }],
				sets: [
					workoutSet({
						oneRm: 120,
						weight: 100,
						volume: 1000,
						recordStatus,
						personalBests: ["volume"],
						confirmedAt: "2024-12-24T03:00:00.000Z",
					}),
				],
			}),
		],
	});

const Workout = ({ recordStatus }: { readonly recordStatus?: "ready" | "failed" | "pending" }) => (
	<WorkoutDetailsView
		compact={false}
		proAvailable={false}
		workout={recordedWorkout(recordStatus)}
		comparisons={[workoutComparison({ volume: 500 })]}
		settings={{ energyUnit: "kcal", unitSystem: "metric" }}
	/>
);

describe("calculated display readiness", () => {
	for (const status of ["pending", "failed"] as const) {
		it.live(
			`keeps workout projections and taxonomy when processing becomes ${status}`,
			() =>
				Effect.gen(function* () {
					const { page, settle } = mountProcessing(<Workout />);
					const body = within(document.body);
					yield* settle("ready", () => {
						expect(document.body.textContent).toContain("1,000 kg × reps");
					});
					page.send({ type: "page-refresh" });
					yield* settle(status, () => {
						expect(document.body.textContent).toContain("1,000 kg × reps");
						expect(document.body.textContent).toContain("+500 kg × reps");
						expect(body.getByRole("heading", { name: "Muscles worked" })).toBeTruthy();
						expect(body.getByRole("columnheader", { name: "Est. 1RM" })).toBeTruthy();
					});
				}),
			testTimeout,
		);
	}

	it.live(
		"keeps pending workout rows masked while the processing poll is ready",
		() =>
			Effect.gen(function* () {
				const { settle } = mountProcessing(<Workout recordStatus="pending" />);
				yield* settle("ready", () => {
					const text = document.body.textContent;
					expect(text).toContain("Sets1");
					expect(text).toContain("100 kg × 10");
					expect(text).toContain("Updating personal bests…");
					expect(text).not.toContain("Retained biceps");
					expect(text).not.toContain("Retained dumbbell");
					expect(
						within(document.body).queryByRole("columnheader", { name: "Est. 1RM" }),
					).toBeNull();
				});
			}),
		testTimeout,
	);
});
