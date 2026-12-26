import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	requireReviewContent,
	ReviewContent,
	SubmissionEnvelope,
} from "@ryot-io/plugin-kit/schema";

import { MediaPosition, mediaPositionError } from "./consumption";
import { MediaEventSnapshot } from "./media-activity-operations";
import { mediaItemUnits } from "./media-activity-profiles";

/** The records a review can be about: one occurrence of consuming its subject. */
export const mediaReviewConsumptionSlugs = [
	"complete",
	"item-complete",
	"progress",
	"dropped",
	"on_hold",
] as const;

const reviewPositionField = { position: Schema.optionalKey(Schema.NullOr(MediaPosition)) };

const reviewConsumptionField = {
	consumptionEventId: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
};

export const MediaReviewCreateInput = Schema.Struct({
	...reviewPositionField,
	...reviewConsumptionField,
	...ReviewContent.fields,
	entityId: Schema.NonEmptyString,
}).pipe(Schema.check(requireReviewContent));

export const reviewPositionError = (
	entitySchemaSlug: string,
	position: null | undefined | MediaPosition,
) => {
	if (position === undefined || position === null) {
		return undefined;
	}
	return mediaPositionError(mediaItemUnits(entitySchemaSlug), position);
};

export type MediaReviewCreateInput = Schema.Schema.Type<typeof MediaReviewCreateInput>;

export const MediaReviewUpdateInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	...reviewPositionField,
	...reviewConsumptionField,
	...ReviewContent.fields,
	expected: MediaEventSnapshot,
	eventId: Schema.NonEmptyString,
	ratingOnly: Schema.optionalKey(Schema.Boolean),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ text, rating, ratingOnly }) =>
				!ratingOnly ||
				(rating !== null && text === null) ||
				"A rating-only edit requires a score and no text.",
		),
		requireReviewContent,
	),
);

export type MediaReviewUpdateInput = typeof MediaReviewUpdateInput.Type;

export const MediaReviewDeleteInput = Schema.Struct({
	...SubmissionEnvelope.fields,
	eventId: Schema.NonEmptyString,
});

export type MediaReviewDeleteInput = typeof MediaReviewDeleteInput.Type;

export const MediaReviewOutput = Schema.Struct({ count: Schema.Int });
