import { createEventChange, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { LogItemInput, LogItemOutput } from "../../shared/log-item";

export default defineOperation({
	slug: "log-item",
	name: "Log an item",
	input: LogItemInput,
	output: LogItemOutput,
	public: {
		auth: "user",
		title: "Log item",
		demoAccess: "protected",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description: "Record that one of your items was logged at the given time.",
	},
	run: ({ itemId, loggedAt }) =>
		Effect.succeed({
			output: { itemId },
			changes: {
				events: {
					changes: [
						createEventChange("logged", {
							properties: {},
							occurredAt: loggedAt,
							eventSchemaSlug: "logged",
							entity: existingEntity(EntityId.make(itemId)),
						}),
					],
				},
			},
		}),
});
