import { DateTime, Option, Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { PluginPropertySchema } from "./property-schemas";

export const PluginProjection = strictStruct({ propertiesSchema: PluginPropertySchema });

export type PluginProjection = Schema.Schema.Type<typeof PluginProjection>;

/** Projection fields the kernel stores as typed columns, so lists filter and order links by them. */
export const PluginProjectionKeys = strictStruct({
	sort: Schema.NonEmptyString,
	filter: Schema.NonEmptyString,
});

export type PluginProjectionKeys = Schema.Schema.Type<typeof PluginProjectionKeys>;

/** The key columns stored with validated projection properties; an absent or invalid key is null. */
export const projectionKeyValues = (
	keys: undefined | PluginProjectionKeys,
	properties: Readonly<Record<string, unknown>>,
) => {
	const text = (field: string | undefined) => {
		const value = field === undefined ? undefined : properties[field];
		return typeof value === "string" ? value : null;
	};
	return {
		filterKey: text(keys?.filter),
		sortAt: Option.getOrNull(
			Option.map(
				Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)(text(keys?.sort)),
				DateTime.formatIso,
			),
		),
	};
};

export const PluginRelationshipProjection = strictStruct({
	propertiesSchema: PluginPropertySchema,
	keys: Schema.optional(PluginProjectionKeys),
});
