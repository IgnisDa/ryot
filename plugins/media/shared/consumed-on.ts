import { Schema } from "@ryot-app/plugin-kit/effect";
import { uniqueIgnoringCase } from "@ryot-app/plugin-kit/schema";

const ConsumedOnText = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)));

export const ConsumedOn = Schema.Array(ConsumedOnText).pipe(
	Schema.check(Schema.isMinLength(1)),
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
	uniqueIgnoringCase(lists.flat());

export const ConsumedOnSelection = Schema.NullOr(Schema.Array(Schema.String));

export const consumedOnLabel = (values: null | readonly string[]): string | undefined =>
	values === null || values.length === 0 ? undefined : values.join(", ");
