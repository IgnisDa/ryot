import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { workoutTemplateDeleteContract } from "../../shared/operation-contracts";

export default defineOperation({
	name: "Delete workout template",
	contract: workoutTemplateDeleteContract,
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
		hints: { destructive: true, idempotent: false },
		description:
			"Permanently delete a workout template and its composed exercise and set data. Returns the deleted template ID.",
	},
});
