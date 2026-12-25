import { mediaFlatRecipes, mediaNumberField } from "./media-recipes";

export const visualNovelRecipes = mediaFlatRecipes({
	slug: "visual-novel",
	alias: "visualNovel",
	summaryIncludes: () => ({}),
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	summaryFields: (entity) => ({ runtime: mediaNumberField(entity, "lengthMinutes") }),
	presentationFields: (entity) => ({ runtime: mediaNumberField(entity, "lengthMinutes") }),
});
