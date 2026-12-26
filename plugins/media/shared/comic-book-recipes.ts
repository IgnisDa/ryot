import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyText, selectedField } from "@ryot-io/plugin-kit/ryotql";

import { ComicBookFormat } from "./comic-book-format";
import type { Table } from "./entity-selections";
import { mediaFlatRecipes, mediaNumberField } from "./media-recipes";

const comicBookFields = (entity: Table) => ({
	pages: mediaNumberField(entity, "pages"),
	format: selectedField(propertyText(entity, "format"), Schema.NullOr(ComicBookFormat)),
});

export const comicBookRecipes = mediaFlatRecipes({
	slug: "comic-book",
	alias: "comicBook",
	summaryIncludes: () => ({}),
	groupSlug: "comic-book-group",
	summaryFields: comicBookFields,
	activityEventFields: () => ({}),
	extraOverviewQueries: () => ({}),
	presentationFields: comicBookFields,
});
