import { defineOperation, StaleBaselineError } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MEDIA_ACTIVITY_FOLLOW_UP_SLUG } from "../../shared/media-activity-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityDeleteContract } from "../../shared/operation-contracts";
import {
	activityCombinations,
	deleteTargetChanges,
	type EditTarget,
	loadEditTargets,
	reviewCombinations,
} from "./media-activity-edits";
import { reviewsNamingConsumption } from "./media-review-consumption";

const MAX_RESTORED_EVENTS = 50;

/** A restored record is a new one, so the review that comes back with it can't name the old one. */
const unlinkedReview = (review: EditTarget): EditTarget => ({
	...review,
	properties: Object.fromEntries(
		Object.entries(review.properties).filter(([key]) => key !== "consumptionEventId"),
	),
});

export default defineOperation({
	name: "Delete media activity",
	contract: mediaActivityDeleteContract,
	public: {
		demoAccess: "protected",
		title: "Delete media activity",
		hints: { destructive: true, idempotent: false },
		description:
			"Permanently delete selected personal media activity events. An optional expected snapshot protects a single event from stale deletion. Set withReviews to also delete the ratings and reviews of the deleted events.",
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
			const reviews =
				input.withReviews === true && targets.length > 0
					? yield* loadEditTargets(
							host,
							yield* reviewsNamingConsumption(
								host,
								targets.map(({ id }) => id),
							),
							reviewCombinations,
							catalogMessage("rejection.record.review-only-delete"),
						)
					: [];
			const restorable =
				targets.length > 0 &&
				targets.length + reviews.length <= MAX_RESTORED_EVENTS &&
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
									events: [...targets, ...reviews.map(unlinkedReview)].map(
										({ entityId, occurredAt, properties, eventSchemaSlug }) => ({
											entityId,
											occurredAt,
											properties,
											eventSchemaSlug,
										}),
									),
								},
							},
						}),
			};
			return targets.length === 0
				? { output }
				: {
						output,
						changes: {
							events: {
								changes: [
									...deleteTargetChanges(
										targets.map(({ id }) => id),
										input.expected,
									).events.changes,
									...deleteTargetChanges(reviews.map(({ id }) => id)).events.changes,
								],
							},
						},
					};
		}),
});
