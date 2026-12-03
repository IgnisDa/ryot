import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	WorkoutDeleteInputSchema,
	WorkoutDeleteOutputSchema,
} from "../../shared/workout-delete-operations";

export default defineOperation({
	name: "Delete workout",
	slug: "workout-delete",
	input: WorkoutDeleteInputSchema,
	output: WorkoutDeleteOutputSchema,
	run: (input) =>
		Effect.succeed({
			output: { entityId: input.entityId },
			changes: {
				entities: { deletes: [{ entityId: input.entityId, entitySchemaSlug: "workout" }] },
			},
		}),
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete workout",
		hints: { readOnly: false, destructive: true, idempotent: false },
		description:
			"Permanently delete a workout and its composed exercise and set data. Returns the deleted workout ID.",
	},
});
