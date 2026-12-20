import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { mediaUserDataContract } from "../../shared/operation-contracts";

export default defineOperation({
	name: "Manage media user data",
	contract: mediaUserDataContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Remove or merge title history",
		hints: { destructive: true, idempotent: false },
		description:
			"Remove media library membership and personal history, or merge that data into another title. Existing user data may be permanently deleted.",
	},
	run: (input) =>
		Effect.succeed({
			output: {},
			changes: {
				entities:
					input.action === "remove"
						? {
								clears: [
									{
										entityId: EntityId.make(input.entityId),
										entitySchemaSlug: input.entitySchemaSlug,
									},
								],
							}
						: {
								merges: [
									{
										entitySchemaSlug: input.entitySchemaSlug,
										mergeFrom: EntityId.make(input.mergeFrom),
										mergeInto: EntityId.make(input.mergeInto),
									},
								],
							},
			},
		}),
});
