import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	WorkoutDeleteInputSchema,
	WorkoutDeleteOutputSchema,
} from "../../shared/workout-delete-operations";

export default defineOperation({
	name: "Delete workout template",
	slug: "workout-template-delete",
	input: WorkoutDeleteInputSchema,
	output: WorkoutDeleteOutputSchema,
	run: (input) =>
		Effect.succeed({
			output: { entityId: input.entityId },
			changes: {
				entities: { deletes: [{ entityId: input.entityId, entitySchemaSlug: "workout-template" }] },
			},
		}),
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete workout template",
		hints: { readOnly: false, destructive: true, idempotent: false },
		description:
			"Permanently delete a workout template and its composed exercise and set data. Returns the deleted template ID.",
	},
});
