import { Schema } from "effect";

import { PropertySchemaWithoutConnections } from "./property-schemas";

const pluginConfigFieldTypes = new Set(["enum", "string", "number", "integer", "boolean"]);

export const PluginConfigSchema = PropertySchemaWithoutConnections.pipe(
	Schema.check(
		Schema.makeFilter((schema) =>
			schema.unknownKeys === "strict" &&
			schema.rules === undefined &&
			Object.values(schema.fields).every(
				(field) =>
					pluginConfigFieldTypes.has(field.type) &&
					field.translatable === undefined &&
					((field.type !== "number" && field.type !== "integer") || field.normalize === undefined),
			)
				? true
				: "Expected a strict, top-level plugin config schema without translation, normalization, or rules",
		),
	),
);

export type PluginConfigSchema = Schema.Schema.Type<typeof PluginConfigSchema>;
