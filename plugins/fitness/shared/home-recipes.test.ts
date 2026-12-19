import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import {
	homeTemplatesRecipe,
	muscleActivityRecipe,
	recentPersonalBestsRecipe,
} from "./home-recipes";

const reference = { kind: "self" } as const;
const rows = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const aggregate = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "aggregate",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

describe("muscleActivityRecipe", () => {
	const recipe = bindRecipe(muscleActivityRecipe({ reference: reference }), {});
	it("lists targets and aggregates occurrences once by recorded target", () => {
		const { queries } = recipe.document;
		expect(Object.keys(queries)).toEqual(["targets", "activity"]);
		expect(queries["activity"]?.from.alias).toBe("muscleOccurrence");
		expect(JSON.stringify(queries["activity"]?.joins)).toContain("jsonElements");
		expect(JSON.stringify(queries["activity"])).not.toContain("startedAt");
		expect(JSON.stringify(queries["activity"])).not.toContain('muscleTarget"');
	});

	it("merges untrained targets with their activity, least recently trained first", () => {
		const decoded = Result.getOrThrow(
			recipe.decode({
				data: {
					targets: rows(
						["back", "calves", "chest", "lats", "neck", "triceps"].map((id) => ({
							id,
							name: id[0]?.toUpperCase() + id.slice(1),
						})),
					),
					activity: aggregate([
						{ id: "chest", weeklySets: 5, lastTrainedAt: "2026-10-15T09:00:00.000Z" },
						{ id: "lats", weeklySets: 2, lastTrainedAt: "2026-10-12T09:00:00.000Z" },
						{ id: "triceps", weeklySets: null, lastTrainedAt: "2026-10-08T09:00:00.000Z" },
						{ id: "back", weeklySets: 1, lastTrainedAt: "2026-10-12T09:00:00.000Z" },
					]),
				},
			}),
		);
		expect(decoded).toEqual([
			{ id: "calves", weeklySets: 0, name: "Calves", lastTrainedAt: null },
			{ id: "neck", name: "Neck", weeklySets: 0, lastTrainedAt: null },
			{ id: "triceps", weeklySets: 0, name: "Triceps", lastTrainedAt: "2026-10-08T09:00:00.000Z" },
			{ id: "back", name: "Back", weeklySets: 1, lastTrainedAt: "2026-10-12T09:00:00.000Z" },
			{ id: "lats", name: "Lats", weeklySets: 2, lastTrainedAt: "2026-10-12T09:00:00.000Z" },
			{ id: "chest", name: "Chest", weeklySets: 5, lastTrainedAt: "2026-10-15T09:00:00.000Z" },
		]);
	});

	it("keeps same-name target identities and histories separate", () => {
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: {
						targets: rows([
							{ id: "private", name: "Chest" },
							{ id: "shared", name: "Chest" },
						]),
						activity: aggregate([
							{ id: "shared", weeklySets: 2, lastTrainedAt: "2026-10-15T09:00:00.000Z" },
							{ id: "private", weeklySets: 0, lastTrainedAt: "2026-10-10T09:00:00.000Z" },
						]),
					},
				}),
			),
		).toEqual<unknown>([
			{ id: "private", name: "Chest", weeklySets: 0, lastTrainedAt: "2026-10-10T09:00:00.000Z" },
			{ id: "shared", name: "Chest", weeklySets: 2, lastTrainedAt: "2026-10-15T09:00:00.000Z" },
		]);
	});
});

describe("recentPersonalBestsRecipe", () => {
	it("returns the newest records with the count of recent ones", () => {
		const decoded = Result.getOrThrow(
			bindRecipe(recentPersonalBestsRecipe({ reference: reference }), { limit: 5 }).decode({
				data: {
					recentCount: aggregate([{ count: 3 }]),
					recent: rows([
						{
							reps: 25,
							weight: 30,
							id: "set-1",
							duration: null,
							distance: null,
							exerciseId: "bench",
							exerciseName: "Bench Press",
							exerciseKind: "reps_and_weight",
							personalBests: ["reps", "weight"],
							occurredAt: "2026-10-15T10:00:00.000Z",
						},
					]),
				},
			}),
		);
		expect(decoded.recentCount).toBe(3);
		expect(decoded.items.map(({ exerciseName }) => exerciseName)).toEqual(["Bench Press"]);
	});

	it("counts recent awards by set time without joining workouts", () => {
		const count = bindRecipe(recentPersonalBestsRecipe({ reference: reference }), { limit: 5 })
			.document.queries["recentCount"];
		expect(count?.joins).toBeUndefined();
		expect(JSON.stringify(count?.where)).toContain('"occurredAt"');
	});
});

describe("homeTemplatesRecipe", () => {
	it("flattens exercise ids and the latest linked workout", () => {
		const decoded = Result.getOrThrow(
			bindRecipe(homeTemplatesRecipe({ reference: reference }), { limit: 8 }).decode({
				data: {
					templates: rows([
						{
							id: "t1",
							name: "Push",
							exerciseCount: 2,
							restriction: null,
							schemaSlug: "workout-template",
							exercises: [{ exerciseId: "bench" }, { exerciseId: "press" }],
							lastWorkout: rows([
								{ endedAt: null, activeDuration: 3600, startedAt: "2026-10-15T09:00:00.000Z" },
							]),
						},
						{
							id: "t2",
							name: "Pull",
							exercises: null,
							exerciseCount: 0,
							restriction: null,
							lastWorkout: rows([]),
							schemaSlug: "workout-template",
						},
					]),
				},
			}),
		);
		expect(
			decoded.map(({ id, exerciseIds, lastWorkout }) => [id, exerciseIds, lastWorkout]),
		).toEqual<unknown>([
			[
				"t1",
				["bench", "press"],
				{ endedAt: null, activeDuration: 3600, startedAt: "2026-10-15T09:00:00.000Z" },
			],
			["t2", [], null],
		]);
	});
});
