import { afterEach, describe, expect } from "bun:test";

import {
	disposePluginBridges,
	mountPluginPage,
	routeLocation,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { fitnessCatalogs, fitnessSavedViewPage } from "../../../tests/client/test-text";
import {
	workoutDetails,
	workoutExercise,
	workoutSet,
} from "../../../tests/client/workout-fixtures";
import { WorkoutDetailsView } from "./screen";

afterEach(disposePluginBridges);

const renderDetails = (workout: Parameters<typeof WorkoutDetailsView>[0]["workout"]) =>
	mountPluginPage(
		() => (
			<WorkoutDetailsView
				compact={false}
				workout={workout}
				proAvailable={false}
				settings={{ energyUnit: "kcal", unitSystem: "metric" }}
			/>
		),
		{
			catalogs: fitnessCatalogs,
			location: routeLocation("/"),
			page: fitnessSavedViewPage({
				settings: {},
				savedViewId: "workout",
				rendererName: "workout",
				dataSources: { queries: {} },
			}),
		},
	);

describe("workout details view", () => {
	it.live(
		"distinguishes active and elapsed duration and converts saved measurements without changing timestamps",
		() =>
			Effect.gen(function* () {
				const workout = workoutDetails({
					caloriesBurnt: 100,
					activeDuration: 3000,
					endedAt: "2026-10-16T11:00:00.000Z",
					startedAt: "2026-10-16T10:00:00.000Z",
					exercises: [
						workoutExercise({
							sets: [
								workoutSet({
									oneRm: 120,
									weight: 100,
									volume: 1000,
									confirmedAt: "2026-10-16T10:30:00.000Z",
								}),
							],
						}),
					],
				});
				const page = mountPluginPage(
					() => (
						<WorkoutDetailsView
							compact={false}
							workout={workout}
							proAvailable={false}
							settings={{ energyUnit: "kJ", unitSystem: "imperial" }}
						/>
					),
					{
						catalogs: fitnessCatalogs,
						location: routeLocation("/"),
						page: fitnessSavedViewPage({
							settings: {},
							savedViewId: "workout",
							rendererName: "workout",
							dataSources: { queries: {} },
						}),
					},
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("220.46 lb")),
				);
				const text = page.container?.textContent ?? "";
				expect(text).toContain("Active duration50m");
				expect(text).toContain("Elapsed duration1h");
				expect(text).toContain("418.4");
				expect(text).toContain("kJ");
				expect(text).toContain("264.55 lb");
				expect(text).toContain("Session flow");
				expect(workout.startedAt).toBe("2026-10-16T10:00:00.000Z");
				expect(workout.exercises.items[0]?.sets.items[0]?.weight).toBe(100);
			}),
		testTimeout,
	);
	it.live(
		"shows set types, RPE, records, comparisons and supersets for a logged workout",
		() =>
			Effect.gen(function* () {
				const page = renderDetails(
					workoutDetails({
						supersets: [{ color: "red", exercises: [1, 2] }],
						exercises: [
							workoutExercise({
								id: "row",
								name: "Upright Barbell Row",
								previousWorkoutStartedAt: "2023-03-28T03:00:00.000Z",
								previousSets: [
									workoutSet({
										reps: 30,
										weight: 15,
										volume: 450,
										duration: null,
										distance: null,
										exerciseOrder: 0,
									}),
								],
								sets: [
									workoutSet({ id: "w", reps: 20, weight: 20, volume: 400, setLot: "warm_up" }),
									workoutSet({
										rpe: 8,
										id: "s1",
										reps: 12,
										weight: 30,
										volume: 360,
										setOrder: 1,
										note: "Had a spotter.",
										personalBests: ["weight"],
									}),
								],
							}),
							workoutExercise({
								id: "down",
								name: "Palms-Down Wrist Curl",
								sets: [workoutSet({ id: "d1", exerciseOrder: 1, recordStatus: "pending" })],
							}),
							workoutExercise({
								id: "up",
								name: "Palms-Up Wrist Curl",
								sets: [workoutSet({ id: "u1", exerciseOrder: 2 })],
							}),
						],
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("Upright Barbell Row")),
				);
				const text = page.container?.textContent ?? "";

				expect(text).toContain("Repeat workout");
				expect(text).toContain("Superset A");
				expect(text).toContain("A1");
				expect(text).toContain("A2");
				expect(text).toContain("+310 kg × reps vs Mar 28, 2023");
				expect(text).toContain("Updating personal bests…");
				expect(text).toContain("“Had a spotter.”");
				const rowCard = page.container?.querySelector('[data-exercise-id="row"]');
				const setLabels = Array.from(
					rowCard?.querySelectorAll('[role="row"] > [role="cell"]:first-child') ?? [],
				).map((cell) => cell.textContent);
				expect(setLabels).toEqual(["W", "1"]);
				expect(rowCard?.textContent).toContain("RPE");
				expect(rowCard?.querySelector('[data-record="true"]')?.textContent).toContain("Weight");
				expect(
					page.container?.querySelector('[data-exercise-id="down"]')?.textContent,
				).not.toContain("RPE");
			}),
		testTimeout,
	);

	it.live(
		"hides the session timeline when sets have no completion times",
		() =>
			Effect.gen(function* () {
				const page = renderDetails(workoutDetails());
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("Seated Dumbbell Curl")),
				);
				expect(page.container?.textContent).not.toContain("Session flow");
			}),
		testTimeout,
	);
});
