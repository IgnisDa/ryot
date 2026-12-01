import { Schema } from "@ryot-app/plugin-kit/effect";

import {
	ACTIVITY_DETAIL_TEXT_LIMIT,
	CONSUMED_ON_SOURCES_LIMIT,
	uniqueIgnoringCase,
} from "./remembered-lists";

const ConsumedOnText = Schema.Trim.pipe(
	Schema.check(Schema.isMinLength(1)),
	Schema.check(Schema.isMaxLength(ACTIVITY_DETAIL_TEXT_LIMIT)),
);

export const ConsumedOn = Schema.Array(ConsumedOnText).pipe(
	Schema.check(Schema.isMinLength(1)),
	Schema.check(Schema.isMaxLength(CONSUMED_ON_SOURCES_LIMIT)),
	Schema.check(
		Schema.makeFilter(
			(values) =>
				new Set(values.map((value) => value.toLowerCase())).size === values.length ||
				"Expected sources that are unique ignoring case",
		),
	),
);

export type ConsumedOn = typeof ConsumedOn.Type;

export const mergeConsumedOn = (...lists: readonly (readonly string[])[]): string[] =>
	uniqueIgnoringCase(lists.flat()).slice(0, CONSUMED_ON_SOURCES_LIMIT);

export const ConsumedOnSelection = Schema.NullOr(Schema.Array(Schema.String));

export const consumedOnLabel = (values: null | readonly string[]): string | undefined =>
	values === null || values.length === 0 ? undefined : values.join(", ");
