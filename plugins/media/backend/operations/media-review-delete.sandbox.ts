import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { MediaReviewDeleteInput, MediaReviewOutput } from "../../shared/media-review-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { deleteTargetChanges, loadEditTargets, reviewCombinations } from "./media-activity-edits";

export default defineOperation({
	output: MediaReviewOutput,
	name: "Delete media review",
	slug: "media-review-delete",
	input: MediaReviewDeleteInput,
	public: {
		auth: "user",
		title: "Delete review",
		demoAccess: "protected",
		hints: { readOnly: false, destructive: true, idempotent: false },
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
