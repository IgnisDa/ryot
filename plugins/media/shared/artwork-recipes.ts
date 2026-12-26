import { Result } from "@ryot-io/plugin-kit/effect";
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
} from "@ryot-io/plugin-kit/ryotql";
import { type PluginIdentityReference, staticChoices } from "@ryot-io/plugin-kit/schema";

import { entityAssetSelection, entityId } from "./entity-selections";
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
			choices: staticChoices(mediaImagePurposes),
			description: "Limit gallery results to this artwork purpose",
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
		map: ({ images, counts, subject }) =>
			Result.succeed({
				...images,
				counts: counts.items,
				authored: subject?.images ?? [],
				assetStatus: subject?.assetStatus ?? null,
			}),
		queries: {
			subject: selectedOptionalRow(entity, {
				where: isMediaEntity,
				orderBy: [ascending(column(entity, "id"))],
				selection: {
					...entityAssetSelection(entity),
					images: selectedField(propertyJson(entity, "images"), MediaImageListSchema),
				},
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
