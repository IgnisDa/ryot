import { mediaFlatRecipes, mediaNumberField, mediaTextField } from "./media-recipes";

export const videoRecipes = mediaFlatRecipes({
	slug: "video",
	alias: "video",
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	summaryFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		channelName: mediaTextField(entity, "channelName"),
	}),
	presentationFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		channelName: mediaTextField(entity, "channelName"),
	}),
});
