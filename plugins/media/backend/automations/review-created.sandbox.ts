import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-kit/effect";
import { entityReadRecipe } from "@ryot-app/plugin-kit/ryotql";

import { eventTarget, kernelCollectionEventTarget, reviewableEntitySchemaSlugs } from "./triggers";

export default defineAutomation({
	name: "Review created",
	slug: "media.review-created",
	trigger: {
		executionScope: "user",
		causationSources: ["api"],
		inputProjection: { event: { properties: [], compareProperties: [] } },
		targets: [
			...reviewableEntitySchemaSlugs.map((slug) => eventTarget(`${slug}:review`)),
			kernelCollectionEventTarget("review"),
		],
	},
	run: ({ automation }, host) => {
		const payload = automation.payload;
		if (
			payload.category !== "change" ||
			payload.resource !== "event" ||
			payload.operation !== "create" ||
			payload.after.eventSchemaSlug !== "review"
		) {
			return Effect.succeed({});
		}
		const event = payload.after;
		return executeRyotqlRecipe(
			host.executeRyotql,
			entityReadRecipe,
			{ entityIds: [event.entityId] },
			{ pages: { entities: { after: undefined, limit: undefined } } },
		).pipe(
			Effect.map(({ items }) => {
				const entity = items[0];
				return entity
					? {
							changes: {
								signals: [
									{
										discriminator: event.id,
										schemaSlug: "review.created",
										properties: {
											reviewEventId: event.id,
											entityName: entity.name,
											entityId: event.entityId,
											entitySchemaSlug: event.entitySchemaSlug,
										},
									},
								],
							},
						}
					: {};
			}),
		);
	},
});
