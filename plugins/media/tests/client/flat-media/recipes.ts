import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyNumber, type Recipe, selectedField } from "@ryot-io/plugin-kit/ryotql";

import {
	mediaFlatRecipes,
	mediaUnlinkedCreatorsOverviewQueries,
} from "../../../shared/media-recipes";

export const flatFixtureRecipes = mediaFlatRecipes({
	slug: "fixture",
	alias: "fixture",
	summaryFields: () => ({}),
	groupSlug: "fixture-group",
	summaryIncludes: () => ({}),
	presentationFields: () => ({}),
	activityEventFields: () => ({}),
	extraOverviewQueries: mediaUnlinkedCreatorsOverviewQueries,
});

export const flatUngroupedFixtureRecipes = mediaFlatRecipes({
	slug: "ungrouped",
	alias: "ungrouped",
	summaryFields: () => ({}),
	summaryIncludes: () => ({}),
	presentationFields: () => ({}),
	extraOverviewQueries: () => ({}),
	activityEventFields: (event) => ({
		fixtureChapter: selectedField(
			propertyNumber(event, "fixtureChapter"),
			Schema.NullOr(Schema.Finite),
		),
	}),
});

export type UngroupedFixtureActivityEvent = UngroupedFixtureActivityResult["events"][number];

type UngroupedFixtureActivityResult = Recipe.Success<
	ReturnType<typeof flatUngroupedFixtureRecipes.activityRecipe>
>;
