import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	add,
	and,
	ascending,
	castText,
	coalesce,
	column,
	conditional,
	count,
	eq,
	first,
	jsonArrayCount,
	jsonArrayFirst,
	jsonElement,
	jsonPath,
	literal,
	NullableNumber,
	propertyJson,
	propertyNumber,
	propertyText,
	selectedField,
	type SelectedRowsSource,
	selectedRowsSource,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { providerArtworkFor, providerArtworkOrder } from "./artwork-recipes";
import {
	entityAssetSelection,
	syncedEntityIdentitySelection,
	type Table,
} from "./entity-selections";
import { type MediaImage, MediaImageAssetSchema, MediaImageSchema } from "./media-image";
import { averageUserRating } from "./user-rating";

export const mediaArtworkPurpose = (slug: string): MediaImage["purpose"] => {
	if (slug === "person") {
		return "profile";
	}
	return slug === "company" ? "logo" : "cover";
};

const storedArtwork = (entity: Table, position: number) => {
	const artwork = table("entityProviderAsset", `${entity.alias}Artwork`);
	return first(artwork, {
		select: column(artwork, "asset"),
		orderBy: providerArtworkOrder(artwork),
		where: and(
			providerArtworkFor(artwork, entity),
			eq(column(artwork, "position"), literal(position)),
		),
	});
};

export const mediaImageOfPurpose = (entity: Table, purpose: MediaImage["purpose"]) => {
	const element = jsonElement();
	return coalesce(
		jsonPath(column(entity, "providerAssetPreview"), "byPurpose", purpose),
		jsonArrayFirst(propertyJson(entity, "images"), {
			select: element,
			orderBy: [ascending(literal(0))],
			where: eq(castText(jsonPath(element, "purpose")), literal(purpose)),
		}),
	);
};

export const mediaLocalizedImageOfPurpose = (entity: Table, purpose: MediaImage["purpose"]) =>
	coalesce(
		conditional(
			eq(propertyText(entity, "localizedArtwork", "purpose"), literal(purpose)),
			propertyJson(entity, "localizedArtwork"),
			literal(null),
		),
		mediaImageOfPurpose(entity, purpose),
	);

export const preferredMediaImageExpression = (
	entity: Table,
	purpose: MediaImage["purpose"] = "cover",
) =>
	coalesce(
		mediaLocalizedImageOfPurpose(entity, purpose),
		jsonPath(column(entity, "providerAssetPreview"), "first"),
		propertyJson(entity, "images", 0),
	);

export const mediaPresentationImageSelection = (
	entity: Table,
	purpose?: MediaImage["purpose"],
) => ({
	image: selectedField(
		preferredMediaImageExpression(entity, purpose),
		Schema.NullOr(MediaImageAssetSchema),
	),
});

export const syncedMediaPresentationSelection = (
	entity: Table,
	purpose?: MediaImage["purpose"],
) => ({
	...syncedEntityIdentitySelection(entity),
	...mediaPresentationImageSelection(entity, purpose),
});

export const mediaDetailArtworkSelection = (entity: Table, purpose: MediaImage["purpose"]) => {
	const artwork = table("entityProviderAsset", `${entity.alias}Artwork`);
	return {
		...entityAssetSelection(entity),
		image: selectedField(
			preferredMediaImageExpression(entity, purpose),
			Schema.NullOr(MediaImageSchema),
		),
		backdropPreviewImage: selectedField(
			mediaImageOfPurpose(entity, "backdrop"),
			Schema.NullOr(MediaImageSchema),
		),
		firstPreviewImage: selectedField(
			coalesce(storedArtwork(entity, 0), propertyJson(entity, "images", 0)),
			Schema.NullOr(MediaImageSchema),
		),
		secondPreviewImage: selectedField(
			coalesce(storedArtwork(entity, 1), propertyJson(entity, "images", 1)),
			Schema.NullOr(MediaImageSchema),
		),
		imageCount: selectedField(
			add(
				count(artwork, { where: providerArtworkFor(artwork, entity) }),
				jsonArrayCount(propertyJson(entity, "images")),
			),
			Schema.Finite,
		),
	};
};

/** The number that sizes up an entity of one schema, in that schema's own unit. */
const AMOUNT_PROPERTY: Readonly<Record<string, string>> = {
	movie: "runtime",
	manga: "chapters",
	anime: "episodes",
	audiobook: "runtime",
	"comic-book": "pages",
	podcast: "totalEpisodes",
	"visual-novel": "lengthMinutes",
};

const NOTE_PROPERTY: Readonly<Record<string, string>> = {
	person: "birthPlace",
	video: "creatorName",
	book: "productionStatus",
	show: "productionStatus",
};

const mediaEntitySelection = (media: Table, slug: string) => {
	const amount = AMOUNT_PROPERTY[slug];
	const note = NOTE_PROPERTY[slug];
	return {
		...syncedMediaPresentationSelection(media, mediaArtworkPurpose(slug)),
		amount: selectedField(
			amount === undefined ? literal(null) : propertyNumber(media, amount),
			NullableNumber,
		),
		note: selectedField(
			note === undefined ? literal(null) : propertyText(media, note),
			Schema.NullOr(Schema.String),
		),
		birthDate: selectedField(
			slug === "person" ? propertyText(media, "birthDate") : literal(null),
			Schema.NullOr(Schema.String),
		),
		year: selectedField(
			slug === "person"
				? literal(null)
				: propertyNumber(media, slug === "company" ? "foundedYear" : "publishYear"),
			NullableNumber,
		),
	};
};
export const mediaEntityPresentationSource = (slug: string) => {
	const media = table("entity", "entity");
	return selectedRowsSource(media, { selection: mediaEntitySelection(media, slug) });
};
export const mediaPresentationSource = (slug: string) => {
	const media = table("entity", "entity");
	return selectedRowsSource(media, {
		selection: {
			...mediaEntitySelection(media, slug),
			rating: selectedField(
				averageUserRating(
					"presentationReview",
					column(media, "id"),
					column(media, "entitySchemaPluginId"),
				),
				Schema.NullOr(Schema.Finite),
			),
		},
	});
};

export type MediaPresentationData =
	ReturnType<typeof mediaPresentationSource> extends SelectedRowsSource<infer Data> ? Data : never;
