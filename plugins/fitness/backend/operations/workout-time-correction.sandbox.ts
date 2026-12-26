import {
	entityUpdateTarget,
	executeRyotqlRecipe,
	expectedEventFields,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { entityEventScopeRevisionRecipe } from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "../../shared/messages.generated";
import { workoutTimeCorrectionContract } from "../../shared/operation-contracts";
import { applyWorkoutTimes } from "../../shared/workout-editor-properties";
import { decodeWorkoutEditorBaseline } from "../../shared/workout-editor-recipes";
import { workoutCompletionRecipe } from "../../shared/workout-taxonomy-recipes";
import { readWorkoutOccurrences } from "./workout-occurrences";

export default defineOperation({
	name: "Correct workout times",
	contract: workoutTimeCorrectionContract,
	public: {
		demoAccess: "protected",
		title: "Correct workout time",
		hints: { destructive: true, idempotent: false },
		description:
			"Correct a workout’s start, end, and active duration using a conflict token. Returns saved, conflict, or invalid; timestamp ordering is validated at runtime.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const decoded = decodeWorkoutEditorBaseline(input.conflictToken);
			if (
				decoded._tag === "Failure" ||
				decoded.success.entity.id !== input.entityId ||
				(input.endedAt !== undefined && Date.parse(input.endedAt) < Date.parse(input.startedAt))
			) {
				return yield* reject(catalogMessage("rejection.workout-time.invalid"));
			}
			const revision = yield* executeRyotqlRecipe(
				host.executeRyotql,
				entityEventScopeRevisionRecipe({ kind: "self" }),
				{ entityId: input.entityId },
			);
			const occurrences = yield* readWorkoutOccurrences(host, input.entityId);
			const completion = yield* executeRyotqlRecipe(
				host.executeRyotql,
				workoutCompletionRecipe({ reference: { kind: "self" } }),
				{ workoutId: input.entityId },
			);
			const moved = [
				...occurrences.map((event) => ({ event, occurredAt: input.startedAt })),
				...(completion === undefined || input.endedAt === undefined
					? []
					: [{ event: completion, occurredAt: input.endedAt }]),
			].filter(({ event, occurredAt }) => Date.parse(event.occurredAt) !== Date.parse(occurredAt));
			const { entity } = decoded.success;
			return {
				output: { entityId: input.entityId },
				changes: {
					entity: {
						name: entity.name,
						entitySchemaSlug: "workout",
						target: entityUpdateTarget(entity),
						properties: applyWorkoutTimes(entity.properties, input),
					},
					events: {
						baselines: [{ revision, entityId: input.entityId }],
						changes: moved.map(({ event, occurredAt }) =>
							updateEventChange(event.id, { occurredAt }, expectedEventFields(event)),
						),
					},
				},
			};
		}),
});
