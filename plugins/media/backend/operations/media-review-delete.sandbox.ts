import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { mediaReviewDeleteContract } from "../../shared/operation-contracts";
import { deleteTargetChanges, loadEditTargets, reviewCombinations } from "./media-activity-edits";

export default defineOperation({
	name: "Delete media review",
	contract: mediaReviewDeleteContract,
	public: {
		auth: "user",
		title: "Delete review",
		demoAccess: "protected",
		hints: { destructive: true, idempotent: false },
		description:
			"Permanently delete an existing private media review and return the affected count.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const targets = yield* loadEditTargets(
				host,
				[input.eventId],
				reviewCombinations,
				catalogMessage("rejection.record.review-only-delete"),
			);
			const output = { count: targets.length };
			return targets.length === 0
				? { output }
				: { output, changes: deleteTargetChanges(targets.map(({ id }) => id)) };
		}),
});
