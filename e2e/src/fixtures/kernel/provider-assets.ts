import { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import {
	ascending,
	column,
	defineRecipe,
	eq,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import type { Client } from "./auth";
import { executeRyotQLRecipe } from "./ryotql";

const entity = table("entity", "entity");
const image = table("entityProviderAsset", "image");

const heldImagesRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				label: "entityId",
				description: "Query argument",
				validation: { required: true },
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ images, subject }) =>
			Result.succeed({
				assetStatus: subject?.assetStatus,
				sourceIds: images.items.map(({ sourceId }) => sourceId),
			}),
		queries: {
			subject: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: eq(column(entity, "id"), recipeParameters.value("entityId")),
				selection: { assetStatus: selectedField(column(entity, "assetStatus"), EnrichmentState) },
			}),
			images: selectedRows(image, {
				limit: 10,
				orderBy: [ascending(column(image, "position"))],
				where: eq(column(image, "entityId"), recipeParameters.value("entityId")),
				selection: { sourceId: selectedField(column(image, "sourceId"), Schema.String) },
			}),
		},
	});
})();

export const readHeldImages = (client: Client, entityId: string) =>
	executeRyotQLRecipe(client, heldImagesRecipe, { entityId });
