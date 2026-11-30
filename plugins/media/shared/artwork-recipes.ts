import { Result } from "@ryot-app/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	countAll,
	defineRecipe,
	eq,
	exists,
	groupAscending,
	parameters,
	propertyJson,
	type Recipe,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
	type TableReference,
} from "@ryot-app/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-app/plugin-kit/schema";

import { entityId } from "./entity-selections";
import {
	MediaImageListSchema,
	mediaImagePurposes,
	MediaImagePurposeSchema,
	MediaImageSchema,
} from "./media-image";
import { catalogMessage } from "./messages.generated";
import { mediaEntityParameters } from "./query-parameters";

export const providerArtworkFor = (artwork: ReturnType<typeof table>, entity: TableReference) =>
	eq(column(artwork, "entityId"), column(entity, "id"));

export const providerArtworkOrder = (artwork: ReturnType<typeof table>) =>
	[ascending(column(artwork, "position")), ascending(column(artwork, "sourceId"))] as const;

const galleryParameters = parameters({
	fields: {
		...mediaEntityParameters.schema.fields,
		purpose: {
			type: "enum",
			label: catalogMessage("property.purpose"),
			description: "Limit gallery results to this artwork purpose",
			choices: { kind: "static", values: mediaImagePurposes.map((value) => ({ value })) },
		},
	},
});

export const mediaGalleryRecipe = ({
	reference,
}: {
	readonly reference: PluginIdentityReference;
}) => {
	const artwork = table("entityProviderAsset", "galleryArtwork");
	const entity = table("entity", "galleryEntity");
	const isMediaEntity = and(
		entityId(entity, galleryParameters.value("entityId")),
		schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
	);
	const where = and(
		eq(column(artwork, "entityId"), galleryParameters.value("entityId")),
		exists(entity, { where: isMediaEntity }),
	);
	return defineRecipe({
		parameters: galleryParameters.schema,
		map: ({ images, counts, authored }) =>
			Result.succeed({ ...images, counts: counts.items, authored: authored?.images ?? [] }),
		queries: {
			authored: selectedOptionalRow(entity, {
				where: isMediaEntity,
				orderBy: [ascending(column(entity, "id"))],
				selection: { images: selectedField(propertyJson(entity, "images"), MediaImageListSchema) },
			}),
			counts: selectedAggregate(artwork, {
				where,
				measures: { count: countAll },
				limit: mediaImagePurposes.length,
				orderBy: [groupAscending("purpose")],
				groupBy: { purpose: selectedField(column(artwork, "purpose"), MediaImagePurposeSchema) },
			}),
			images: selectedRows(artwork, {
				orderBy: providerArtworkOrder(artwork),
				selection: { image: selectedField(column(artwork, "asset"), MediaImageSchema) },
				where: and(
					where,
					galleryParameters.whenSet(
						"purpose",
						eq(column(artwork, "purpose"), galleryParameters.value("purpose")),
					),
				),
			}),
		},
	});
};

export type MediaGalleryPage = Recipe.Success<ReturnType<typeof mediaGalleryRecipe>>;
