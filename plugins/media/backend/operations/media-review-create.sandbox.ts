import { createEventChange, existingEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Result, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation, reject } from "@ryot-app/plugin-backend-sdk/operation";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	executeRyotqlRecipe,
	or,
	parameters,
	selectedField,
	selectedOptionalRow,
	table,
} from "@ryot-app/plugin-backend-sdk/ryotql";
import { EntityId, reviewProperties } from "@ryot-app/plugin-kit/schema";

import {
	MediaReviewCreateInput,
	MediaReviewOutput,
	reviewPositionError,
} from "../../shared/media-review-operations";
import { mediaLibraryMemberEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import { requireReviewConsumption } from "./media-review-consumption";

const reviewTargetRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				validation: { required: true },
				description: "Entity Id for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const entity = table("entity", "reviewTarget");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ target }) => Result.succeed(target),
		queries: {
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				selection: {
					id: selectedField(column(entity, "id"), Schema.String),
					entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
				},
				where: and(
					eq(column(entity, "id"), inputParameters.value("entityId")),
					or(
						...mediaLibraryMemberEntitySchemaSlugs.map((slug) =>
							entitySchemaPredicate(entity, slug, { kind: "self" }),
						),
					),
				),
			}),
		},
	});
})();
export default defineOperation({
	output: MediaReviewOutput,
	name: "Create media review",
	slug: "media-review-create",
	input: MediaReviewCreateInput,
	public: {
		auth: "user",
		title: "Write review",
		demoAccess: "protected",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description:
			"Create a private media review with a rating or text, optionally linking an existing consumption event. Repeated calls can create additional review events.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const target = yield* executeRyotqlRecipe(host.executeRyotql, reviewTargetRecipe, {
				entityId: input.entityId,
			});
			if (target === undefined) {
				return yield* reject(catalogMessage("rejection.review.target-not-found"));
			}
			const { position, consumptionEventId } = input;
			const positionError = reviewPositionError(target.entitySchemaSlug, position);
			if (positionError !== undefined) {
				return yield* reject(positionError);
			}
			if (consumptionEventId) {
				yield* requireReviewConsumption(host, { entityId: target.id, eventId: consumptionEventId });
			}
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							createEventChange(`review:${target.id}`, {
								eventSchemaSlug: "review",
								entity: existingEntity(EntityId.make(target.id)),
								properties: {
									...reviewProperties(input),
									...(position ? { position } : {}),
									...(consumptionEventId ? { consumptionEventId } : {}),
								},
							}),
						],
					},
				},
			};
		}),
});
