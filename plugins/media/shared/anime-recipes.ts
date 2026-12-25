import { propertyJson, selectedField } from "@ryot-io/plugin-kit/ryotql";

import { AiringScheduleListSchema } from "./anime";
import { listStateActivityPropertiesField } from "./list-state-recipes";
import { mediaFlatRecipes, mediaNumberField, mediaTrailerSelection } from "./media-recipes";

export const animeRecipes = mediaFlatRecipes({
	slug: "anime",
	alias: "anime",
	summaryIncludes: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: (entity) => ({ episodes: mediaNumberField(entity, "episodes") }),
	activityEventFields: (event) => ({ listState: listStateActivityPropertiesField(event) }),
	summaryFields: (entity) => ({
		...mediaTrailerSelection(entity),
		episodes: mediaNumberField(entity, "episodes"),
		airingSchedule: selectedField(propertyJson(entity, "airingSchedule"), AiringScheduleListSchema),
	}),
});
