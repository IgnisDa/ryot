import { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { Recipe } from "@ryot-io/ryotql";
import {
	ascending,
	column,
	defineRecipe,
	inArray,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Array as Arr, Effect, Result, Schema } from "effect";

import { IsoDateString, RowOwnership } from "./codecs";

export const entityWatchRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityIds: {
				type: "array",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.entities"),
				items: {
					type: "string",
					validation: { required: true },
					description: "Query argument value",
					label: kernelMessage("recipe.parameter.value"),
				},
			},
		},
	});

	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ entities }) => Result.succeed(entities.items),
		queries: {
			entities: selectedRows(entity, {
				limit: 100,
				orderBy: [ascending(column(entity, "id"))],
				where: inArray(column(entity, "id"), recipeParameters.list("entityIds")),
				selection: {
					id: selectedField(column(entity, "id"), EntityId),
					properties: selectedField(column(entity, "properties"), JsonValue),
					ownership: selectedField(column(entity, "ownership"), RowOwnership),
					assetStatus: selectedField(column(entity, "assetStatus"), EnrichmentState),
					populationStatus: selectedField(column(entity, "populationStatus"), EnrichmentState),
					externalId: selectedField(column(entity, "externalId"), Schema.NullOr(Schema.String)),
					entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), EntitySchemaSlug),
					translationStatus: selectedField(column(entity, "translationStatus"), EnrichmentState),
					populatedAt: selectedField(column(entity, "populatedAt"), Schema.NullOr(IsoDateString)),
					providerId: selectedField(column(entity, "providerId"), Schema.NullOr(SandboxProviderId)),
					relatedPopulationStatus: selectedField(
						column(entity, "relatedPopulationStatus"),
						EnrichmentState,
					),
					entitySchemaPluginId: selectedField(
						column(entity, "entitySchemaPluginId"),
						Schema.NullOr(PluginId),
					),
				},
			}),
		},
	});
})();

export type EntityWatchResult = Recipe.Success<typeof entityWatchRecipe>;

export const loadEntityWatches = Effect.fn("loadEntityWatches")(function* <E, R>(
	entityIds: readonly string[],
	query: (entityIds: readonly string[]) => Effect.Effect<EntityWatchResult, E, R>,
) {
	const results = yield* Effect.forEach(Arr.chunksOf(Arr.dedupe(entityIds), 100), query);
	return results.flat();
});
