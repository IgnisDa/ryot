import { defineOperation, StaleBaselineError } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityDeleteContract } from "../../shared/operation-contracts";
import { activityCombinations, deleteTargetChanges, loadEditTargets } from "./media-activity-edits";

export default defineOperation({
	name: "Delete media activity",
	contract: mediaActivityDeleteContract,
	public: {
		auth: "user",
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
			const output = { count: targets.length };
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
