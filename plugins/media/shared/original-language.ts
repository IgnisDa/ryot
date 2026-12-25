import { Schema } from "@ryot-io/plugin-kit/effect";
import { propertyText, selectedField } from "@ryot-io/plugin-kit/ryotql";

import type { Table } from "./entity-selections";

export const originalLanguageSelection = (entity: Table) => ({
	originalLanguage: selectedField(
		propertyText(entity, "originalLanguage"),
		Schema.NullOr(Schema.String),
	),
});
