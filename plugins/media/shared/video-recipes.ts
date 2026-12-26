import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyJson, selectedField } from "@ryot-io/plugin-kit/ryotql";

import { mediaFlatRecipes, mediaNumberField, mediaTextField } from "./media-recipes";
import { VideoChapterListSchema } from "./video-chapters";

export const videoRecipes = mediaFlatRecipes({
	slug: "video",
	alias: "video",
	summaryIncludes: () => ({}),
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		creatorName: mediaTextField(entity, "creatorName"),
	}),
	summaryFields: (entity) => ({
		duration: mediaNumberField(entity, "duration"),
		sourceUrl: mediaTextField(entity, "sourceUrl"),
		viewCount: mediaNumberField(entity, "viewCount"),
		likeCount: mediaNumberField(entity, "likeCount"),
		creatorName: mediaTextField(entity, "creatorName"),
		chapters: selectedField(propertyJson(entity, "chapters"), VideoChapterListSchema),
		tags: selectedField(propertyJson(entity, "tags"), Schema.NullOr(Schema.Array(Schema.String))),
	}),
});
