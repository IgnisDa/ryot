import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Array, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	inArray,
	literal,
	parameters,
	propertyText,
	readAllPages,
	schemaOwnerPredicate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { mediaReviewConsumptionSlugs } from "../../shared/media-review-operations";
import { catalogMessage } from "../../shared/messages.generated";

const REVIEW_PAGE_SIZE = 100;

const reviewConsumptionRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			eventId: {
				type: "string",
				validation: { required: true },
				description: "Event Id for this selection",
				label: catalogMessage("query-parameter.event"),
			},
		},
	});
	const event = table("event", "reviewConsumption");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ consumption }) => Result.succeed(consumption),
		queries: {
			consumption: selectedOptionalRow(event, {
				orderBy: [ascending(column(event, "id"))],
				where: and(
					eq(column(event, "id"), inputParameters.value("eventId")),
					schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "self" }),
				),
				selection: {
					entityId: selectedField(column(event, "entityId"), Schema.String),
					eventSchemaSlug: selectedField(column(event, "eventSchemaSlug"), Schema.String),
				},
			}),
		},
	});
})();
const reviewableSlugs = new Set<string>(mediaReviewConsumptionSlugs);

/** A review may name one completion, progress or status record of the entity it is written on. */
export const requireReviewConsumption = (
	host: Pick<ScriptHost, "executeRyotql">,
	input: { readonly eventId: string; readonly entityId: string },
) =>
	Effect.gen(function* () {
		const consumption = yield* executeRyotqlRecipe(host.executeRyotql, reviewConsumptionRecipe, {
			eventId: input.eventId,
		});
		if (consumption === undefined) {
			return yield* reject(catalogMessage("rejection.review.consumption-not-found"));
		}
		if (!reviewableSlugs.has(consumption.eventSchemaSlug)) {
			return yield* reject(catalogMessage("rejection.review.consumption-not-reviewable"));
		}
		if (consumption.entityId !== input.entityId) {
			return yield* reject(catalogMessage("rejection.review.consumption-other-entity"));
		}
		return yield* Effect.void;
	});
const reviewsOfConsumptionRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			eventIds: {
				type: "array",
				validation: { required: true },
				description: "Events the reviews name",
				label: catalogMessage("query-parameter.events"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const review = table("event", "consumptionReview");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ reviews }) => Result.succeed(reviews),
		queries: {
			reviews: selectedRows(review, {
				limit: REVIEW_PAGE_SIZE,
				orderBy: [ascending(column(review, "id"))],
				selection: { id: selectedField(column(review, "id"), Schema.String) },
				where: and(
					schemaOwnerPredicate(review, "eventSchemaPluginId", { kind: "self" }),
					eq(column(review, "eventSchemaSlug"), literal("review")),
					inArray(propertyText(review, "consumptionEventId"), inputParameters.list("eventIds")),
				),
			}),
		},
	});
})();
/** The ratings and reviews that name any of `eventIds`. */
export const reviewsNamingConsumption = (
	host: Pick<ScriptHost, "executeRyotql">,
	eventIds: readonly string[],
) =>
	Effect.forEach(Array.chunksOf(eventIds, REVIEW_PAGE_SIZE), (chunk) =>
		readAllPages((after) =>
			executeRyotqlRecipe(
				host.executeRyotql,
				reviewsOfConsumptionRecipe,
				{ eventIds: chunk },
				{ pages: { reviews: { after } } },
			),
		),
	).pipe(Effect.map((pages) => pages.flatMap(({ items }) => items.map(({ id }) => id))));
