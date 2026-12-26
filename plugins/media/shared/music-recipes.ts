import {
	leadPeopleInclude,
	mediaBooleanField,
	mediaFlatRecipes,
	mediaNumberField,
} from "./media-recipes";

/** One more than a line names, so it can say that there are more. */
const LEAD_ARTISTS = 3;

export const musicRecipes = mediaFlatRecipes({
	slug: "music",
	alias: "music",
	groupSlug: "music-group",
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	summaryIncludes: (entity, reference) => ({
		artists: leadPeopleInclude(entity, "music", reference, LEAD_ARTISTS),
	}),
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
