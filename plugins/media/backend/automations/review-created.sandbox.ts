import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { entityReadRecipe, executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/ryotql";

export default defineAutomation({
	name: "Review Created Detector",
	slug: "automation.review-created",
	inputProjection: { event: { properties: [], compareProperties: [] } },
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
