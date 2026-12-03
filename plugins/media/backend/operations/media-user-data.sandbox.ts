import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import { MediaUserDataInput, MediaUserDataOutput } from "../../shared/media-user-data-operations";

export default defineOperation({
	slug: "media-user-data",
	input: MediaUserDataInput,
	output: MediaUserDataOutput,
	name: "Manage media user data",
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Remove or merge title history",
		hints: { readOnly: false, destructive: true, idempotent: false },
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
