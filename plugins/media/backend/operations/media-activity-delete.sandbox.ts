import { defineOperation, StaleBaselineError } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MEDIA_ACTIVITY_FOLLOW_UP_SLUG } from "../../shared/media-activity-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityDeleteContract } from "../../shared/operation-contracts";
import { activityCombinations, deleteTargetChanges, loadEditTargets } from "./media-activity-edits";

const MAX_RESTORED_EVENTS = 50;

export default defineOperation({
	name: "Delete media activity",
	contract: mediaActivityDeleteContract,
	public: {
		demoAccess: "protected",
		title: "Delete media activity",
		hints: { destructive: true, idempotent: false },
		description:
			"Permanently delete selected personal media activity events. An optional expected snapshot protects a single event from stale deletion.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const targets = yield* loadEditTargets(
				host,
				input.eventIds,
				activityCombinations,
				catalogMessage("rejection.record.activity-only-delete"),
			);
			if (targets.length === 0 && input.expected !== undefined) {
				return yield* new StaleBaselineError({ conflict: "event-not-found" });
			}
			const restorable =
				targets.length > 0 &&
				targets.length <= MAX_RESTORED_EVENTS &&
				targets.every(({ sessionEntityId }) => sessionEntityId === null);
			const output = {
				count: targets.length,
				...(!restorable
					? {}
					: {
							followUps: {
								undo: true as const,
								operationSlug: MEDIA_ACTIVITY_FOLLOW_UP_SLUG,
								context: {
									kind: "deleted",
									events: targets.map(({ entityId, occurredAt, properties, eventSchemaSlug }) => ({
										entityId,
										occurredAt,
										properties,
										eventSchemaSlug,
									})),
								},
							},
						}),
			};
			return targets.length === 0
				? { output }
				: {
						output,
						changes: deleteTargetChanges(
							targets.map(({ id }) => id),
							input.expected,
						),
					};
		}),
});
