import { Schema } from "effect";

import type { AppPropertyDefinition, PropertySchema } from "../../../schema/property-schema";
import { isSupportedUploadFileExtension } from "../../assets/upload-policy";
import { isServerUrlProperty } from "../http-origins";
import { AuthoredPropertySchema } from "../manifest-text";

const findPropertyDefinition = <T>(
	select: (property: AppPropertyDefinition<unknown>) => T | undefined,
) => {
	const find = (property: AppPropertyDefinition<unknown>): T | undefined => {
		if (property.type === "array") {
			return find(property.items);
		}
		if (property.type === "object") {
			for (const child of Object.values(property.properties)) {
				const result = find(child);
				if (result !== undefined) {
					return result;
				}
			}
			return undefined;
		}
		return select(property);
	};
	return find;
};

export const hasDynamicChoices = findPropertyDefinition((property) =>
	(property.type === "enum" || property.type === "enum-array") &&
	property.choices.kind === "dynamic"
		? true
		: undefined,
);

export const hasUploadFormat = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "upload" ? true : undefined,
);

export const unsupportedUploadFileExtension = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "upload"
		? property.format.allowedFileExtensions.find(
				(extension) => !isSupportedUploadFileExtension(extension),
			)
		: undefined,
);

const hasOAuthConnectionFormat = findPropertyDefinition((property) =>
	property.type === "string" && property.format?.kind === "oauth-connection" ? true : undefined,
);

export const rejectsOAuthConnectionFormats = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every((property) => !hasOAuthConnectionFormat(property)) ||
		"OAuth connection fields are only supported by integration provider settings schemas",
);

const PropertySchemaWithoutUploads = Schema.toType(AuthoredPropertySchema).pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every((property) => !hasUploadFormat(property)) ||
				"Upload fields are only supported by import input schemas",
		),
	),
);

const hasServerUrlFormat = (property: AppPropertyDefinition<unknown>): boolean =>
	isServerUrlProperty(property) ||
	(property.type === "array" && hasServerUrlFormat(property.items)) ||
	(property.type === "object" && Object.values(property.properties).some(hasServerUrlFormat));

const rejectsServerUrlFormats = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every((property) => !hasServerUrlFormat(property)) ||
		"Server URL fields are only supported by plugin config, integration provider settings, and import input schemas",
);

export const serverUrlFieldsAreTopLevel = Schema.makeFilter(
	(schema: PropertySchema<unknown>) =>
		Object.values(schema.fields).every(
			(property) => isServerUrlProperty(property) || !hasServerUrlFormat(property),
		) || "Server URL fields must be top-level string fields",
);

export const PropertySchemaWithoutConnections = PropertySchemaWithoutUploads.pipe(
	Schema.check(rejectsOAuthConnectionFormats),
);

export const PluginPropertySchema = PropertySchemaWithoutConnections.pipe(
	Schema.check(rejectsServerUrlFormats),
);

const hasSecretField = (property: AppPropertyDefinition<unknown>): boolean =>
	property.secret === true ||
	(property.type === "array" && hasSecretField(property.items)) ||
	(property.type === "object" && Object.values(property.properties).some(hasSecretField));

const isUserSettingsProperty = (property: AppPropertyDefinition<unknown>): boolean => {
	if (property.type === "object") {
		return false;
	}
	if (property.type === "array") {
		return ["number", "string", "boolean", "integer"].includes(property.items.type);
	}
	if (property.type === "enum" || property.type === "enum-array") {
		return property.choices.kind === "static";
	}
	return true;
};

export const PluginUserSettingsSchema = PluginPropertySchema.pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every((property) => !hasSecretField(property)) ||
				"Plugin user settings cannot contain secret fields",
		),
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every(isUserSettingsProperty) ||
				"Plugin user settings require primitive fields, primitive arrays, or static choices",
		),
	),
);

export const IntegrationSettingsSchema = PropertySchemaWithoutUploads.pipe(
	Schema.check(
		Schema.makeFilter(
			(schema) =>
				Object.values(schema.fields).every(
					(property) => property.type === "string" || !hasOAuthConnectionFormat(property),
				) || "OAuth connection fields must be top-level string settings",
		),
		serverUrlFieldsAreTopLevel,
	),
);
