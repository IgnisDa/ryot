import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";

export const browseSort = <Text extends Schema.Top>(text: Text) =>
	strictStruct({
		label: text,
		ascending: text,
		descending: text,
		defaultDirection: Schema.Literals(["asc", "desc"]),
	});

/** How a sort's value reads beside the items it orders. */
export const BrowseSortValueType = Schema.Literals([
	"text",
	"date",
	"year",
	"number",
	"rating",
	"boolean",
]);
export type BrowseSortValueType = typeof BrowseSortValueType.Type;

/** The field a sorted page carries each item's ordering value in. */
export const SORT_VALUE_FIELD = "__sortValue";

export const BrowseSort = browseSort(DisplayText);
export type BrowseSort = typeof BrowseSort.Type;

/** A sort as a list offers it. */
export const BrowseSortOption = strictStruct({
	...BrowseSort.fields,
	key: Schema.NonEmptyString,
	type: Schema.NullOr(BrowseSortValueType),
});
