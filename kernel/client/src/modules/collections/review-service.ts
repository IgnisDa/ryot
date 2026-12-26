import {
	type ReviewContent,
	reviewProperties,
	reviewPropertiesPatch,
	reviewPropertyKeys,
} from "@ryot-io/contract/modules/events/review";
import type { EventWritePrecondition } from "@ryot-io/contract/modules/events/schemas";
import { EventSchemaSlug } from "@ryot-io/contract/schema/brands";
import type { EntityId, EventId } from "@ryot-io/contract/schema/brands";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { Recipe } from "@ryot-io/ryotql";
import {
	collectionReviewsRecipe,
	type CollectionReviewsResult,
} from "@ryot-io/ryotql-recipes/collection-reviews";
import { Effect, Schema } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { defineKernelMutation, type KernelOperationContext } from "#/host-services";

export type CollectionReview = CollectionReviewsResult["items"][number];
type ReviewCommand =
	| { readonly action: "delete"; readonly eventId: EventId }
	| {
			readonly action: "save";
			readonly draft: ReviewContent;
			readonly collectionId: EntityId;
			readonly initial: null | CollectionReview;
	  };

export class ReviewNotSaved extends Schema.TaggedError<
	ReviewNotSaved,
	{ readonly brand: unique symbol }
>()("ReviewNotSaved", {}) {}

export const collectionReviewsQuery = createRyotQuery<
	Recipe.Arguments<typeof collectionReviewsRecipe> & {
		readonly after?: string;
		readonly limit?: number;
	},
	CollectionReviewsResult
>(({ input, client }) =>
	client.data.query(
		collectionReviewsRecipe,
		{ collectionId: input.collectionId },
		{ pages: { reviews: { after: input.after, limit: input.limit } } },
	),
);

const reviewPrecondition = (review: CollectionReview): EventWritePrecondition => {
	const properties = review.properties;
	return {
		properties,
		kind: "fields",
		entityId: review.entityId,
		occurredAt: review.occurredAt,
		sessionEntityId: review.sessionEntityId,
		absentProperties: reviewPropertyKeys.filter((key) => !Object.hasOwn(properties, key)),
	};
};

export const collectionReviewMutation = defineKernelMutation(
	({
		input,
		hostServices,
	}: KernelOperationContext<{ readonly onSaved: () => void; readonly command: ReviewCommand }>) =>
		Effect.gen(function* () {
			const runEvents = bindAuthenticatedGroup(
				hostServices.runtime.runSync(AuthenticatedApi),
				"events",
			);
			const command = input.command;
			if (command.action === "delete") {
				yield* runEvents(hostServices.scope, (group) =>
					group.delete({ params: { eventId: command.eventId } }),
				);
			} else {
				const { draft, initial } = command;
				if (initial === null) {
					const result = yield* runEvents(hostServices.scope, (group) =>
						group.create({
							payload: [
								{
									entityId: command.collectionId,
									properties: reviewProperties(draft),
									eventSchemaSlug: EventSchemaSlug.make("review"),
								},
							],
						}),
					);
					if (result.outcomes[0]?.status !== "written") {
						return yield* new ReviewNotSaved();
					}
				} else {
					yield* runEvents(hostServices.scope, (group) =>
						group.update({
							params: { eventId: initial.id },
							payload: {
								expected: reviewPrecondition(initial),
								properties: reviewPropertiesPatch(draft),
							},
						}),
					);
				}
			}
			return input.onSaved();
		}),
);
