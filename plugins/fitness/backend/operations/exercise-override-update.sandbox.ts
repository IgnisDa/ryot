import { executeRyotqlRecipe, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId, type JsonValue } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import { exerciseOverrideUpdateContract } from "../../shared/operation-contracts";
import {
	workoutEditorExercisesRecipe,
	workoutEditorMembershipRecipe,
} from "../../shared/workout-editor-recipes";

export default defineOperation({
	name: "Update exercise preferences",
	contract: exerciseOverrideUpdateContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Update exercise preferences",
		hints: { idempotent: true, destructive: true },
		description:
			"Change personal exercise preferences on its fitness library membership. Returns whether the exercise was saved or missing.",
	},
	run: ({ overrides, exerciseId }, host) =>
		Effect.gen(function* () {
			const exercises = yield* executeRyotqlRecipe(
				host.executeRyotql,
				workoutEditorExercisesRecipe({ reference: { kind: "self" } }),
				{ exerciseIds: [exerciseId] },
				{ pages: { exercises: { after: undefined } } },
			);
			const membership = yield* executeRyotqlRecipe(
				host.executeRyotql,
				workoutEditorMembershipRecipe({ reference: { kind: "self" } }),
				{ exerciseId },
			);
			if (exercises.items.length !== 1 || membership === null) {
				return yield* reject(catalogMessage("rejection.exercise-override.missing-exercise"));
			}
			return {
				output: {},
				changes: {
					relationships: {
						upserts: [
							{
								propertiesMode: "merge" as const,
								relationshipSchemaSlug: "in-fitness-library",
								source: existingEntity(EntityId.make(exerciseId)),
								target: existingEntity(EntityId.make(membership.targetEntityId)),
								properties: Object.fromEntries(
									Object.entries(overrides).flatMap(
										([key, value]: [string, JsonValue | undefined]) =>
											value === undefined ? [] : [[key, value]],
									),
								),
							},
						],
					},
				},
			};
		}),
});
