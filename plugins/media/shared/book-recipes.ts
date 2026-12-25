import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyBoolean, selectedField } from "@ryot-io/plugin-kit/ryotql";

import {
	mediaFlatRecipes,
	mediaNumberField,
	mediaUnlinkedCreatorsOverviewQueries,
} from "./media-recipes";

export const bookRecipes = mediaFlatRecipes({
	slug: "book",
	alias: "book",
	groupSlug: "book-group",
	summaryIncludes: () => ({}),
	activityEventFields: () => ({}),
	extraOverviewQueries: mediaUnlinkedCreatorsOverviewQueries,
	presentationFields: (entity) => ({ pages: mediaNumberField(entity, "pages") }),
	summaryFields: (entity) => ({
		pages: mediaNumberField(entity, "pages"),
		isCompilation: selectedField(
			propertyBoolean(entity, "isCompilation"),
			Schema.NullOr(Schema.Boolean),
		),
	}),
});
