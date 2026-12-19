import { mediaBooleanField, mediaFlatRecipes, mediaNumberField } from "./media-recipes";

export const musicRecipes = mediaFlatRecipes({
	slug: "music",
	alias: "music",
	groupSlug: "music-group",
	consumptionUnit: "minutes",
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		explicitLanguage: mediaBooleanField(entity, "explicitLanguage"),
	}),
	summaryFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		explicitLanguage: mediaBooleanField(entity, "explicitLanguage"),
		byVariousArtists: mediaBooleanField(entity, "byVariousArtists"),
	}),
});
