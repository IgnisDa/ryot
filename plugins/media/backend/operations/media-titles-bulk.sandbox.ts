import { createEventChange, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { completionProperties } from "../../shared/media-activity-operations";
import { isEpisodicParent } from "../../shared/media-activity-profiles";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaTitlesBulkContract } from "../../shared/operation-contracts";

export default defineOperation({
	contract: mediaTitlesBulkContract,
	name: "Change several media titles",
	public: {
		demoAccess: "protected",
		title: "Change several titles",
		hints: { destructive: true, idempotent: false },
		description:
			"Finish several titles of one type, add them to the backlog, or remove them from the library with all of their personal history. Removing can't be undone.",
	},
	run: ({ action, entityIds, entitySchemaSlug }) =>
		Effect.gen(function* () {
			const output = { count: entityIds.length };
			if (action === "remove") {
				return {
					output,
					changes: {
						entities: {
							clears: entityIds.map((id) => ({ entitySchemaSlug, entityId: EntityId.make(id) })),
						},
					},
				};
			}
			if (action === "complete" && isEpisodicParent(entitySchemaSlug)) {
				return yield* reject(catalogMessage("rejection.activity.cannot-complete-directly"));
			}
			const now = DateTime.formatIso(yield* DateTime.now);
			const event =
				action === "complete"
					? completionProperties({ kind: "now" }, now, {})
					: { properties: {}, occurredAt: now };
			return {
				output,
				changes: {
					events: {
						changes: entityIds.map((id) =>
							createEventChange(`${action}:${id}`, {
								...event,
								eventSchemaSlug: action,
								entity: existingEntity(EntityId.make(id)),
							}),
						),
					},
				},
			};
		}),
});
