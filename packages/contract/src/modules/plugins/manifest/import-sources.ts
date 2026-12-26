import { Schema } from "effect";

import { HttpUrl, strictStruct } from "../../../schema/utils";
import { SourcePlan } from "../execution";
import { AuthoredPropertySchema, ManifestText } from "../manifest-text";
import { pluginManifestSlug } from "./primitives";
import {
	hasDynamicChoices,
	hasUploadFormat,
	rejectsOAuthConnectionFormats,
	serverUrlFieldsAreTopLevel,
	unsupportedUploadFileExtension,
} from "./property-schemas";

const PluginImportSourceFields = {
	name: ManifestText,
	slug: pluginManifestSlug,
	description: ManifestText,
	workflowSlug: pluginManifestSlug,
	plan: Schema.optional(SourcePlan),
};

const ImportInputSchema = Schema.toType(AuthoredPropertySchema).pipe(
	Schema.check(
		Schema.makeFilter((schema) => {
			const extension = Object.values(schema.fields)
				.map(unsupportedUploadFileExtension)
				.find((value) => value !== undefined);
			return extension === undefined
				? true
				: `Unsupported import upload file extension: ${extension}`;
		}),
	),
	Schema.check(rejectsOAuthConnectionFormats, serverUrlFieldsAreTopLevel),
	Schema.check(
		Schema.makeFilter((schema) =>
			schema.unknownKeys === "strict" &&
			Object.values(schema.fields).every((property) => !hasDynamicChoices(property)) &&
			Object.values(schema.fields).every(
				(property) => property.type === "string" || !hasUploadFormat(property),
			)
				? true
				: "Expected a strict import input schema with static choices and only top-level uploads",
		),
	),
);

const PluginImportExportHelp = strictStruct({
	docsUrl: Schema.optional(HttpUrl),
	steps: Schema.optional(Schema.Array(ManifestText).pipe(Schema.check(Schema.isMinLength(1)))),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				value.docsUrl !== undefined ||
				value.steps !== undefined ||
				"Expected import export help documentation or steps",
		),
	),
);

export const PluginImportSource = strictStruct({
	...PluginImportSourceFields,
	inputSchema: ImportInputSchema,
	exportHelp: Schema.optional(PluginImportExportHelp),
});

export type PluginImportSource = Schema.Schema.Type<typeof PluginImportSource>;
