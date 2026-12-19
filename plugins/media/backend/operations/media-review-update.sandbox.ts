import { expectedEventFields, updateEventChange } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EventId, reviewPropertiesPatch } from "@ryot-io/plugin-kit/schema";

import { mediaReviewDeclaredProperties } from "../../shared/media-activity-fields";
import {
	MediaReviewOutput,
	MediaReviewUpdateInput,
	reviewPositionError,
} from "../../shared/media-review-operations";
import { catalogMessage } from "../../shared/messages.generated";
import {
	loadEditTargets,
	requireDeclaredProperties,
	reviewCombinations,
} from "./media-activity-edits";
import { requireReviewConsumption } from "./media-review-consumption";

export default defineOperation({
	output: MediaReviewOutput,
	name: "Update media review",
	slug: "media-review-update",
	input: MediaReviewUpdateInput,
	public: {
		auth: "user",
		title: "Update review",
		demoAccess: "protected",
		hints: { destructive: true, idempotent: false },
		description:
			"Replace rating or text on an existing private media review. Rejects stale edits using the expected review snapshot.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const [target] = yield* loadEditTargets(
				host,
				[input.eventId],
				reviewCombinations,
				catalogMessage("rejection.record.review-only-edit"),
			);
			if (target === undefined) {
				return yield* reject(catalogMessage("rejection.review.not-found"));
			}
			yield* requireDeclaredProperties(
				target,
				mediaReviewDeclaredProperties(target.entitySchemaSlug),
			);
			const { position, consumptionEventId } = input;
			const positionError = reviewPositionError(target.entitySchemaSlug, position);
			if (positionError !== undefined) {
				return yield* reject(positionError);
			}
			if (
				consumptionEventId &&
				consumptionEventId !== input.expected.properties["consumptionEventId"]
			) {
				yield* requireReviewConsumption(host, {
					eventId: consumptionEventId,
					entityId: input.expected.entityId,
				});
			}
			const { set, remove } =
				input.ratingOnly && input.rating !== null
					? { remove: [], set: { rating: input.rating } }
					: reviewPropertiesPatch(input);
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							updateEventChange(
								EventId.make(target.id),
								{
									properties: {
										set: {
											...set,
											...(position ? { position } : {}),
											...(consumptionEventId ? { consumptionEventId } : {}),
										},
										remove: [
											...remove,
											...(position === null ? ["position"] : []),
											...(consumptionEventId === null ? ["consumptionEventId"] : []),
										],
									},
								},
								expectedEventFields(input.expected),
							),
						],
					},
				},
			};
		}),
});
