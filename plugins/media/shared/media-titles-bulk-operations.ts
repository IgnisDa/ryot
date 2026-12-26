import { Schema } from "@ryot-io/plugin-kit/effect";

import { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";

export const MediaTitlesBulkInput = Schema.Struct({
	action: Schema.Literals(["remove", "backlog", "complete"]),
	entitySchemaSlug: Schema.Literals(builtinMediaEntitySchemaSlugs),
	entityIds: Schema.NonEmptyArray(Schema.NonEmptyString).check(Schema.isMaxLength(20)),
});

export const MediaTitlesBulkOutput = Schema.Struct({ count: Schema.Int });
