import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyBoolean, selectedField } from "@ryot-io/plugin-kit/ryotql";

import { mediaFlatRecipes, mediaNumberField } from "./media-recipes";

export const musicRecipes = mediaFlatRecipes({
	slug: "music",
	alias: "music",
	groupSlug: "music-group",
	consumptionUnit: "minutes",
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: (entity) => ({ duration: mediaNumberField(entity, "duration") }),
	summaryFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		byVariousArtists: selectedField(
			propertyBoolean(entity, "byVariousArtists"),
			Schema.NullOr(Schema.Boolean),
		),
	}),
});
