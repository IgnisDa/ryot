import {
	mediaFlatRecipes,
	mediaNumberField,
	mediaTrailerSelection,
	mediaWatchProviderSelection,
} from "./media-recipes";
import { originalLanguageSelection } from "./original-language";

export const movieRecipes = mediaFlatRecipes({
	slug: "movie",
	alias: "movie",
	groupSlug: "movie-group",
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: (entity) => ({ runtime: mediaNumberField(entity, "runtime") }),
	summaryFields: (entity) => ({
		...originalLanguageSelection(entity),
		...mediaTrailerSelection(entity),
		...mediaWatchProviderSelection(entity),
		runtime: mediaNumberField(entity, "runtime"),
	}),
});
