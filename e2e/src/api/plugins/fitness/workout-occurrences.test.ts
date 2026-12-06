import { EventSchemaSlug } from "@ryot-app/contract/schema/brands";
import { historicalFitnessRankingRecipe } from "@ryot-app/fitness-plugin/analytics-recipes";
import {
	exerciseEquipmentRecipe,
	exerciseTargetsRecipe,
} from "@ryot-app/fitness-plugin/taxonomy-recipes";
import { workoutCardsRecipe } from "@ryot-app/fitness-plugin/workout-list-recipes";
import { reportingArguments } from "@ryot-app/ryotql-recipes/reporting-parameters";
import { randomUuid } from "@ryot-app/testing/random";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { Effect, Result } from "effect";

import { type Client, createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { getEntity } from "~/fixtures/kernel/entities";
import { listEventsForEntity } from "~/fixtures/kernel/events";
import { fitnessRecipes } from "~/fixtures/plugins/fitness";
import { createExerciseEntityFixture } from "~/fixtures/plugins/fitness/exercises";
import {
	deleteWorkout,
	editTarget,
	keepSet,
	loadWorkoutBaseline,
	saveWorkoutData,
	workoutData,
	workoutEditorTimes,
	workoutOccurrence,
	workoutReference,
	workoutSet,
} from "~/fixtures/plugins/fitness/workout-editor";
import {
	createWorkoutOccurrenceTaxonomy,
	findWorkoutExerciseEventSchema,
	readWorkoutOccurrences,
} from "~/fixtures/plugins/fitness/workout-occurrences";
import {
	createWorkoutEntityFixture,
	findWorkoutSetEventSchema,
} from "~/fixtures/plugins/fitness/workouts";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

type OccurrenceTaxonomy = Effect.Success<ReturnType<typeof createWorkoutOccurrenceTaxonomy>>;
type WorkoutOccurrenceProperties = Effect.Success<
	ReturnType<typeof readWorkoutOccurrences>
>[number]["properties"];

const byExerciseOrder = <T extends { readonly properties: { readonly exerciseOrder: number } }>(
	occurrences: readonly T[],
) =>
	[...occurrences].sort(
		(left, right) => left.properties.exerciseOrder - right.properties.exerciseOrder,
	);

const expectedOccurrenceProperties = (taxonomy: OccurrenceTaxonomy, exerciseOrder: number) => ({
	exerciseOrder,
	exerciseKind: "reps_and_weight",
	equipment: [...taxonomy.equipment].sort(compareCodeUnits),
	targets: [...taxonomy.targets]
		.map(({ role, entityId }) => ({ role, entityId }))
		.sort((left, right) => compareCodeUnits(left.entityId, right.entityId)),
});

const orderedOccurrenceProperties = (
	properties: WorkoutOccurrenceProperties,
): WorkoutOccurrenceProperties => ({
	...properties,
	equipment: [...properties.equipment].sort(compareCodeUnits),
	targets: [...properties.targets].sort((left, right) =>
		compareCodeUnits(left.entityId, right.entityId),
	),
});

const requireRanking = <T extends { readonly id: string }>(items: readonly T[], entityId: string) =>
	requirePresent(
		items.find(({ id }) => id === entityId),
		`Expected an analytics ranking row for ${entityId}`,
	);

const readRankings = (
	client: Client,
	reference: Effect.Success<ReturnType<typeof workoutReference>>,
	kind: "targets" | "equipment" | "exercises",
) =>
	Effect.gen(function* () {
		const { items } = yield* fitnessRecipes.execute(
			client,
			historicalFitnessRankingRecipe({ reference }),
			{
				kind,
				...reportingArguments({
					grouping: "auto",
					comparison: "none",
					range: { kind: "all-time" },
				}),
			},
		);
		return items;
	});

it.live("rejects direct orphan sets and empty occurrences without partial writes", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const { workoutId } = yield* createWorkoutEntityFixture(client);
		const { workoutSetEventSchema } = yield* findWorkoutSetEventSchema(client);
		const workoutExerciseEventSchema = yield* findWorkoutExerciseEventSchema(client);
		const orphan = yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						entityId: exerciseId,
						sessionEntityId: workoutId,
						eventSchemaSlug: workoutSetEventSchema.id,
						occurredAt: workoutEditorTimes.setOccurredAt,
						properties: { reps: 5, weight: 10, setOrder: 0, exerciseOrder: 0 },
					},
				],
			}),
		);
		expect(orphan).toMatchObject({
			count: 0,
			failure: { index: 0, reason: { code: "mutation-conflict" } },
			outcomes: [{ index: 0, status: "failed", reason: { code: "mutation-conflict" } }],
		});
		const reference = yield* workoutReference(client);
		const emptyOccurrence = yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						entityId: exerciseId,
						sessionEntityId: workoutId,
						properties: { exerciseOrder: 0 },
						occurredAt: workoutEditorTimes.startedAt,
						eventSchemaSlug: workoutExerciseEventSchema.id,
					},
				],
			}),
		);
		expect(emptyOccurrence).toMatchObject({
			count: 0,
			failure: { index: 0, reason: { code: "mutation-conflict" } },
			outcomes: [{ index: 0, status: "failed", reason: { code: "mutation-conflict" } }],
		});
		expect(yield* listEventsForEntity(client, exerciseId, undefined, 100)).toEqual([]);
		expect(yield* readRankings(client, reference, "exercises")).toEqual([]);
	}),
);

it.live("rejects direct occurrence rebinding and last-set or anchor deletion", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const saved = yield* saveWorkoutData(
			client,
			workoutData({
				occurrences: [
					workoutOccurrence(exerciseId, [workoutSet(), workoutSet()]),
					workoutOccurrence(exerciseId, [workoutSet()]),
				],
			}),
		);
		const before = yield* listEventsForEntity(client, exerciseId, undefined, 100);
		const occurrences = byExerciseOrder(
			yield* readWorkoutOccurrences(client, exerciseId, saved.entityId),
		);
		const firstSet = requirePresent(
			before.find(
				({ properties, eventSchemaSlug }) =>
					eventSchemaSlug === "workout-set" && properties["exerciseOrder"] === 0,
			),
			"Expected a set from the first occurrence",
		);
		const lastSet = requirePresent(
			before.find(
				({ properties, eventSchemaSlug }) =>
					eventSchemaSlug === "workout-set" && properties["exerciseOrder"] === 1,
			),
			"Expected the last set from the second occurrence",
		);
		for (const exerciseOrder of [1, 2]) {
			const rejected = yield* Effect.flip(
				client.call((c) =>
					c.events.update({
						params: { eventId: firstSet.id },
						payload: { properties: { remove: [], set: { exerciseOrder } } },
					}),
				),
			);
			assertTaggedError(rejected, "EventBadRequest");
			expect(rejected.reason).toMatchObject({ code: "mutation-conflict" });
		}
		const anchor = requirePresent(occurrences[1], "Expected the second occurrence");
		for (const eventId of [lastSet.id, anchor.id]) {
			const rejected = yield* Effect.flip(
				client.call((c) => c.events.delete({ params: { eventId } })),
			);
			assertTaggedError(rejected, "EventBadRequest");
			expect(rejected.reason).toMatchObject({ code: "mutation-conflict" });
		}
		expect(yield* listEventsForEntity(client, exerciseId, undefined, 100)).toEqual(before);
	}),
);

it.live("serializes concurrent direct deletions so one set and its occurrence remain", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const saved = yield* saveWorkoutData(
			client,
			workoutData({ occurrences: [workoutOccurrence(exerciseId, [workoutSet(), workoutSet()])] }),
		);
		const originalOccurrences = yield* readWorkoutOccurrences(client, exerciseId, saved.entityId);
		const before = yield* loadWorkoutBaseline(client, saved.entityId);
		expect(before.baseline.sets).toHaveLength(2);
		const results = yield* Effect.forEach(
			before.baseline.sets,
			({ id: eventId }) =>
				client.call((c) => c.events.delete({ params: { eventId } })).pipe(Effect.result),
			{ concurrency: 2 },
		);
		expect(results.filter(Result.isSuccess)).toHaveLength(1);
		const failures = results.filter(Result.isFailure);
		expect(failures).toHaveLength(1);
		const rejected = requirePresent(failures[0], "Expected one deletion to fail").failure;
		assertTaggedError(rejected, "EventBadRequest");
		expect(rejected.reason).toMatchObject({ code: "mutation-conflict" });
		const remaining = yield* loadWorkoutBaseline(client, saved.entityId);
		expect(remaining.baseline.sets).toHaveLength(1);
		expect(yield* readWorkoutOccurrences(client, exerciseId, saved.entityId)).toEqual(
			originalOccurrences,
		);
	}),
);

it.live("records repeated exercise occurrences with exact taxonomy and ranking counts", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const taxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
			equipmentCount: 2,
			targetRoles: ["primary", "secondary", "stabilizer", null],
		});
		const saved = yield* saveWorkoutData(
			client,
			workoutData({
				occurrences: [
					workoutOccurrence(exerciseId, [workoutSet()]),
					workoutOccurrence(exerciseId, [workoutSet()]),
				],
			}),
		);

		const occurrences = byExerciseOrder(
			yield* readWorkoutOccurrences(client, exerciseId, saved.entityId),
		);
		expect(occurrences).toHaveLength(2);
		expect(new Set(occurrences.map(({ id }) => id)).size).toBe(2);
		expect(occurrences.map(({ eventSchemaSlug }) => eventSchemaSlug)).toEqual([
			EventSchemaSlug.make("workout-exercise"),
			EventSchemaSlug.make("workout-exercise"),
		]);
		expect(occurrences.map(({ occurredAt }) => occurredAt)).toEqual([
			workoutEditorTimes.startedAt,
			workoutEditorTimes.startedAt,
		]);
		expect(occurrences.map(({ sessionEntityId }) => sessionEntityId)).toEqual([
			saved.entityId,
			saved.entityId,
		]);
		expect(
			occurrences.map(({ properties }) => orderedOccurrenceProperties(properties)),
		).toEqual<unknown>([
			expectedOccurrenceProperties(taxonomy, 0),
			expectedOccurrenceProperties(taxonomy, 1),
		]);

		const reference = yield* workoutReference(client);
		const cards = yield* fitnessRecipes.execute(client, workoutCardsRecipe({ reference }), {
			workoutIds: [saved.entityId],
		});
		const card = requirePresent(cards.items[0], "Expected workout card");
		expect(card.muscleCount).toBe(3);
		for (const target of taxonomy.targets) {
			const muscle = card.muscles.items.find(({ id }) => id === target.entityId);
			if (target.role === "stabilizer") {
				expect(muscle).toBeUndefined();
			} else {
				expect(muscle).toMatchObject({ sets: target.role === "secondary" ? 1 : 2 });
			}
		}
		const targetRankings = yield* readRankings(client, reference, "targets");
		for (const target of taxonomy.targets) {
			const expectedWeight =
				target.role === null ? 2 : { primary: 2, secondary: 1, stabilizer: 0 }[target.role];
			expect(requireRanking(targetRankings, target.entityId)).toMatchObject({
				sets: 2,
				workouts: 1,
				exerciseOccurrences: 2,
				weightedSets: expectedWeight,
			});
		}
		const exerciseRankings = yield* readRankings(client, reference, "exercises");
		expect(requireRanking(exerciseRankings, exerciseId)).toMatchObject({
			sets: 2,
			workouts: 1,
			weightedSets: 2,
			exerciseOccurrences: 2,
		});
	}),
);

it.live("summarizes workout card muscles across more than one page of occurrences", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const taxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
			equipmentCount: 0,
			targetRoles: ["primary"],
		});
		const saved = yield* saveWorkoutData(
			client,
			workoutData({
				occurrences: Array.from({ length: 101 }, () =>
					workoutOccurrence(exerciseId, [workoutSet()]),
				),
			}),
		);
		const reference = yield* workoutReference(client);
		const cards = yield* fitnessRecipes.execute(client, workoutCardsRecipe({ reference }), {
			workoutIds: [saved.entityId],
		});
		const card = requirePresent(cards.items[0], "Expected workout card");
		expect(card.muscleCount).toBe(1);
		expect(card.muscles.items).toMatchObject([{ sets: 101, id: taxonomy.targets[0]?.entityId }]);
	}),
);

it.live("freezes prior occurrences and rankings when exercise taxonomy changes", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const originalTaxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
			equipmentCount: 1,
			targetRoles: ["primary"],
		});
		const originalTarget = requirePresent(
			originalTaxonomy.targets[0],
			"Expected the original target",
		);
		const originalEquipment = requirePresent(
			originalTaxonomy.equipment[0],
			"Expected the original equipment",
		);
		const oldWorkout = yield* saveWorkoutData(
			client,
			workoutData({ occurrences: [workoutOccurrence(exerciseId, [workoutSet()])] }),
		);
		const oldOccurrences = yield* readWorkoutOccurrences(client, exerciseId, oldWorkout.entityId);
		const oldOccurrence = requirePresent(oldOccurrences[0], "Expected the old workout occurrence");
		expect(oldOccurrence).toMatchObject({ occurredAt: workoutEditorTimes.startedAt });
		expect(orderedOccurrenceProperties(oldOccurrence.properties)).toEqual<unknown>(
			expectedOccurrenceProperties(originalTaxonomy, 0),
		);
		const reference = yield* workoutReference(client);
		const targetsBeforeChange = yield* readRankings(client, reference, "targets");
		const originalTargetRank = requireRanking(targetsBeforeChange, originalTarget.entityId);
		expect(originalTargetRank).toMatchObject({
			sets: 1,
			workouts: 1,
			weightedSets: 1,
			exerciseOccurrences: 1,
		});
		const equipmentBeforeChange = yield* readRankings(client, reference, "equipment");
		const originalEquipmentRank = requireRanking(equipmentBeforeChange, originalEquipment);

		const addedTaxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
			equipmentCount: 1,
			targetRoles: ["secondary"],
		});
		const addedTarget = requirePresent(addedTaxonomy.targets[0], "Expected the added target");
		const addedEquipment = requirePresent(
			addedTaxonomy.equipment[0],
			"Expected the added equipment",
		);
		expect(yield* readWorkoutOccurrences(client, exerciseId, oldWorkout.entityId)).toEqual(
			oldOccurrences,
		);
		const targetsAfterChange = yield* readRankings(client, reference, "targets");
		expect(requireRanking(targetsAfterChange, originalTarget.entityId)).toEqual(originalTargetRank);
		const equipmentAfterChange = yield* readRankings(client, reference, "equipment");
		expect(requireRanking(equipmentAfterChange, originalEquipment)).toEqual(originalEquipmentRank);

		const newStartedAt = "2026-10-02T10:00:00.000Z";
		const newWorkout = yield* saveWorkoutData(
			client,
			workoutData({
				startedAt: newStartedAt,
				occurrences: [
					workoutOccurrence(exerciseId, [
						workoutSet({ occurredAt: newStartedAt, confirmedAt: newStartedAt }),
					]),
				],
			}),
		);
		const newOccurrences = yield* readWorkoutOccurrences(client, exerciseId, newWorkout.entityId);
		const newOccurrence = requirePresent(newOccurrences[0], "Expected the new workout occurrence");
		const changedTaxonomy = {
			targets: [...originalTaxonomy.targets, ...addedTaxonomy.targets],
			equipment: [...originalTaxonomy.equipment, ...addedTaxonomy.equipment],
		};
		expect(newOccurrence).toMatchObject({ occurredAt: newStartedAt });
		expect(orderedOccurrenceProperties(newOccurrence.properties)).toEqual<unknown>(
			expectedOccurrenceProperties(changedTaxonomy, 0),
		);
		expect(orderedOccurrenceProperties(oldOccurrence.properties)).toEqual<unknown>(
			expectedOccurrenceProperties(originalTaxonomy, 0),
		);

		const finalTargets = yield* readRankings(client, reference, "targets");
		expect(requireRanking(finalTargets, originalTarget.entityId)).toMatchObject({
			sets: 2,
			workouts: 2,
			weightedSets: 2,
			exerciseOccurrences: 2,
		});
		expect(requireRanking(finalTargets, addedTarget.entityId)).toMatchObject({
			sets: 1,
			workouts: 1,
			weightedSets: 0.5,
			exerciseOccurrences: 1,
		});
		const finalEquipment = yield* readRankings(client, reference, "equipment");
		expect(requireRanking(finalEquipment, originalEquipment)).toMatchObject({
			sets: 2,
			workouts: 2,
			weightedSets: 2,
			exerciseOccurrences: 2,
		});
		expect(requireRanking(finalEquipment, addedEquipment)).toMatchObject({
			sets: 1,
			workouts: 1,
			weightedSets: 1,
			exerciseOccurrences: 1,
		});
	}),
);

it.live("retains occurrences through historical reorder and edit, then removes one position", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client);
		const taxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
			equipmentCount: 1,
			targetRoles: ["primary", "stabilizer"],
		});
		const created = yield* saveWorkoutData(
			client,
			workoutData({
				occurrences: [
					workoutOccurrence(exerciseId, [workoutSet()]),
					workoutOccurrence(exerciseId, [workoutSet()]),
				],
			}),
		);
		const originalOccurrences = byExerciseOrder(
			yield* readWorkoutOccurrences(client, exerciseId, created.entityId),
		);
		const firstOccurrence = requirePresent(originalOccurrences[0], "Expected the first occurrence");
		const secondOccurrence = requirePresent(
			originalOccurrences[1],
			"Expected the second occurrence",
		);
		const original = yield* loadWorkoutBaseline(client, created.entityId);
		const firstSet = requirePresent(
			original.baseline.sets.find(({ properties }) => properties["exerciseOrder"] === 0),
			"Expected the first set",
		);
		const secondSet = requirePresent(
			original.baseline.sets.find(({ properties }) => properties["exerciseOrder"] === 1),
			"Expected the second set",
		);

		yield* saveWorkoutData(
			client,
			workoutData({
				target: editTarget(original),
				name: original.baseline.entity.name,
				occurrences: [
					workoutOccurrence(exerciseId, [keepSet(secondSet)], { sourceExerciseOrder: 1 }),
					workoutOccurrence(exerciseId, [keepSet(firstSet)], { sourceExerciseOrder: 0 }),
				],
			}),
		);
		const reorderedOccurrences = byExerciseOrder(
			yield* readWorkoutOccurrences(client, exerciseId, created.entityId),
		);
		expect(reorderedOccurrences.map(({ id }) => id)).toEqual([
			secondOccurrence.id,
			firstOccurrence.id,
		]);
		expect(
			reorderedOccurrences.map(({ properties }) => orderedOccurrenceProperties(properties)),
		).toEqual<unknown>([
			expectedOccurrenceProperties(taxonomy, 0),
			expectedOccurrenceProperties(taxonomy, 1),
		]);

		const reorderedBaseline = yield* loadWorkoutBaseline(client, created.entityId);
		const reorderedFirstSet = requirePresent(
			reorderedBaseline.baseline.sets.find(({ properties }) => properties["exerciseOrder"] === 0),
			"Expected the reordered first set",
		);
		const reorderedSecondSet = requirePresent(
			reorderedBaseline.baseline.sets.find(({ properties }) => properties["exerciseOrder"] === 1),
			"Expected the reordered second set",
		);
		expect(reorderedFirstSet.id).toBe(secondSet.id);
		expect(reorderedSecondSet.id).toBe(firstSet.id);
		yield* saveWorkoutData(
			client,
			workoutData({
				target: editTarget(reorderedBaseline),
				name: `${reorderedBaseline.baseline.entity.name} unrelated edit`,
				occurrences: [
					workoutOccurrence(exerciseId, [keepSet(reorderedFirstSet)], { sourceExerciseOrder: 0 }),
					workoutOccurrence(exerciseId, [keepSet(reorderedSecondSet)], { sourceExerciseOrder: 1 }),
				],
			}),
		);
		const afterUnrelatedEdit = byExerciseOrder(
			yield* readWorkoutOccurrences(client, exerciseId, created.entityId),
		);
		expect(afterUnrelatedEdit.map(({ id }) => id)).toEqual(
			reorderedOccurrences.map(({ id }) => id),
		);
		expect(
			afterUnrelatedEdit.map(({ properties }) => ({
				targets: properties.targets,
				equipment: properties.equipment,
				exerciseKind: properties.exerciseKind,
			})),
		).toEqual(
			reorderedOccurrences.map(({ properties }) => ({
				targets: properties.targets,
				equipment: properties.equipment,
				exerciseKind: properties.exerciseKind,
			})),
		);
		expect(
			afterUnrelatedEdit.map(({ properties }) => orderedOccurrenceProperties(properties)),
		).toEqual<unknown>([
			expectedOccurrenceProperties(taxonomy, 0),
			expectedOccurrenceProperties(taxonomy, 1),
		]);

		const beforeRemoval = yield* loadWorkoutBaseline(client, created.entityId);
		const retainedSet = requirePresent(
			beforeRemoval.baseline.sets.find(({ properties }) => properties["exerciseOrder"] === 0),
			"Expected a set at the retained position",
		);
		const removedOccurrence = requirePresent(
			afterUnrelatedEdit[1],
			"Expected the occurrence to remove",
		);
		yield* saveWorkoutData(
			client,
			workoutData({
				target: editTarget(beforeRemoval),
				name: beforeRemoval.baseline.entity.name,
				occurrences: [
					workoutOccurrence(exerciseId, [keepSet(retainedSet)], { sourceExerciseOrder: 0 }),
				],
			}),
		);
		const remainingOccurrences = yield* readWorkoutOccurrences(
			client,
			exerciseId,
			created.entityId,
		);
		expect(remainingOccurrences).toHaveLength(1);
		expect(remainingOccurrences[0]).toMatchObject({
			id: requirePresent(afterUnrelatedEdit[0], "Expected retained occurrence").id,
		});
		expect(
			orderedOccurrenceProperties(
				requirePresent(remainingOccurrences[0], "Expected retained occurrence").properties,
			),
		).toEqual<unknown>(expectedOccurrenceProperties(taxonomy, 0));
		expect(remainingOccurrences.map(({ id }) => id)).not.toContain(removedOccurrence.id);
		const remainingBaseline = yield* loadWorkoutBaseline(client, created.entityId);
		expect(remainingBaseline.baseline.sets.map(({ id }) => id)).toEqual([retainedSet.id]);
	}),
);

it.live(
	"deleting a workout removes its occurrences and sets but keeps exercise taxonomy and other records",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { exerciseId } = yield* createExerciseEntityFixture(client);
			const taxonomy = yield* createWorkoutOccurrenceTaxonomy(client, exerciseId, {
				equipmentCount: 1,
				targetRoles: ["primary"],
			});
			const deletedWorkout = yield* saveWorkoutData(
				client,
				workoutData({ occurrences: [workoutOccurrence(exerciseId, [workoutSet()])] }),
			);
			const survivingWorkout = yield* saveWorkoutData(
				client,
				workoutData({
					startedAt: "2026-10-02T10:00:00.000Z",
					occurrences: [
						workoutOccurrence(exerciseId, [
							workoutSet({
								occurredAt: "2026-10-02T10:00:00.000Z",
								confirmedAt: "2026-10-02T10:00:00.000Z",
							}),
						]),
					],
				}),
			);
			const reference = yield* workoutReference(client);

			expect(
				yield* deleteWorkout(client, {
					submittedAt: nowIso(),
					submissionId: yield* randomUuid,
					entityId: deletedWorkout.entityId,
				}),
			).toEqual({ entityId: deletedWorkout.entityId });

			expect(yield* readWorkoutOccurrences(client, exerciseId, deletedWorkout.entityId)).toEqual(
				[],
			);
			expect(
				yield* readWorkoutOccurrences(client, exerciseId, survivingWorkout.entityId),
			).toHaveLength(1);
			expect((yield* getEntity(client, exerciseId)).id).toBe(exerciseId);
			expect((yield* getEntity(client, survivingWorkout.entityId)).id).toBe(
				survivingWorkout.entityId,
			);
			const survivingBaseline = yield* loadWorkoutBaseline(client, survivingWorkout.entityId);
			expect(survivingBaseline.baseline.sets).toHaveLength(1);
			const setEvents = yield* listEventsForEntity(client, exerciseId, undefined, 100, {
				eventSchemaSlug: "workout-set",
			});
			expect(
				setEvents.filter(({ sessionEntityId }) => sessionEntityId === deletedWorkout.entityId),
			).toEqual([]);
			expect(
				setEvents.filter(({ sessionEntityId }) => sessionEntityId === survivingWorkout.entityId),
			).toHaveLength(1);

			const [targets, equipment] = yield* Effect.all([
				fitnessRecipes.execute(
					client,
					exerciseTargetsRecipe({ reference }),
					{ exerciseId },
					{ pages: { targets: { limit: 100 } } },
				),
				fitnessRecipes.execute(
					client,
					exerciseEquipmentRecipe({ reference }),
					{ exerciseId },
					{ pages: { equipment: { limit: 100 } } },
				),
			]);
			expect(targets.items.map(({ id, role }) => ({ role, entityId: id }))).toEqual(
				[...taxonomy.targets].sort((left, right) =>
					compareCodeUnits(left.entityId, right.entityId),
				),
			);
			expect(equipment.items.map(({ id }) => id)).toEqual(
				[...taxonomy.equipment].sort(compareCodeUnits),
			);
		}),
);
