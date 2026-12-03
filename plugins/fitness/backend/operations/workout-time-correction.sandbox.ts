import {
	entityUpdateTarget,
	expectedEventFields,
	updateEventChange,
} from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation, reject } from "@ryot-app/plugin-backend-sdk/operation";
import {
	entityEventScopeRevisionRecipe,
	executeRyotqlRecipe,
} from "@ryot-app/plugin-backend-sdk/ryotql";
import { EventId } from "@ryot-app/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import { applyWorkoutTimes } from "../../shared/workout-editor-properties";
import { decodeWorkoutEditorBaseline } from "../../shared/workout-editor-recipes";
import {
	WorkoutTimeCorrectionInputSchema,
	WorkoutTimeCorrectionOutputSchema,
} from "../../shared/workout-time-operations";
import { readWorkoutOccurrences } from "./workout-occurrences";

export default defineOperation({
	name: "Correct workout times",
	slug: "workout-time-correction",
	input: WorkoutTimeCorrectionInputSchema,
	output: WorkoutTimeCorrectionOutputSchema,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Correct workout time",
		hints: { readOnly: false, destructive: true, idempotent: false },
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
				entityEventScopeRevisionRecipe,
				{ entityId: input.entityId },
			);
			const occurrences = yield* readWorkoutOccurrences(host, input.entityId);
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
						changes: occurrences
							.filter(({ occurredAt }) => Date.parse(occurredAt) !== Date.parse(input.startedAt))
							.map((occurrence) =>
								updateEventChange(
									EventId.make(occurrence.id),
									{ occurredAt: input.startedAt },
									expectedEventFields(occurrence),
								),
							),
					},
				},
			};
		}),
});
