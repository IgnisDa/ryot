import { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { EntityEditorSaveSubmission } from "@ryot-io/contract/modules/entities/editor";
import type { EntityEditorDeclaration } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import type { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { retainPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import type { Message } from "@ryot-io/i18n/message";
import {
	initialSchemaFormValues,
	type SchemaFormMode,
	type SchemaFormValues,
	toSchemaFormPayload,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { Schema } from "effect";

export type EditorProperties = Readonly<Record<string, unknown>>;

export type EditorRelationshipTargets = Readonly<
	Record<string, readonly EditorRelationshipTarget[]>
>;

export type EditorRelationshipTarget = {
	readonly name: string;
	readonly entityId: EntityId;
	readonly properties: EditorProperties;
};

export type EditorRelationshipDefinition = {
	readonly slug: string;
	readonly name: Message;
	/** Shown right after the name, before the fields. */
	readonly leading: boolean;
	readonly relatedEntitySchemaSlug: string;
	readonly propertiesSchema: PropertySchema;
	readonly direction: EntityEditorDeclaration["relationships"][number]["direction"];
};

const isManagedAsset = Schema.is(ManagedAssetLocator);

export const entityFormValues = (
	schema: PropertySchema,
	properties: EditorProperties,
): SchemaFormValues => initialSchemaFormValues(schema, undefined, properties);

export const entityPropertiesPayload = (
	schema: PropertySchema,
	values: SchemaFormValues,
	mode: SchemaFormMode,
	stored: EditorProperties,
): Record<string, unknown> =>
	retainPropertySecrets(
		schema,
		stored,
		toSchemaFormPayload(schema, values, mode, entityFormValues(schema, stored)),
	);

const propertyAssets = (
	property: AppPropertyDefinition,
	value: unknown,
): readonly ManagedAssetLocator[] => {
	if (property.type === "object" && property.validation?.asset) {
		return isManagedAsset(value) ? [value] : [];
	}
	if (property.type === "array" && Array.isArray(value)) {
		return value.flatMap((item) => propertyAssets(property.items, item));
	}
	if (
		property.type === "object" &&
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value)
	) {
		return Object.entries(property.properties).flatMap(([key, child]) =>
			propertyAssets(child, Reflect.get(value, key)),
		);
	}
	return [];
};

export const managedAssetsOf = (
	properties: EditorProperties,
	schema: PropertySchema,
): readonly ManagedAssetLocator[] =>
	Object.entries(schema.fields).flatMap(([key, property]) =>
		propertyAssets(property, properties[key]),
	);

export const buildSubmission = (input: {
	name: string;
	entitySchema: EntitySchemaReference;
	properties: Record<string, unknown>;
	relationships: EditorRelationshipTargets;
	target: EntityEditorSaveSubmission["target"];
}): EntityEditorSaveSubmission => ({
	action: "save",
	target: input.target,
	name: input.name.trim(),
	properties: input.properties,
	entitySchema: input.entitySchema,
	relationships: entityRelationshipPayload(input.relationships),
});

export const entityRelationshipPayload = (
	relationships: EditorRelationshipTargets,
): EntityEditorSaveSubmission["relationships"] =>
	Object.entries(relationships).map(([relationshipSchemaSlug, targets]) => ({
		relationshipSchemaSlug,
		targets: targets.map(({ entityId, properties }) => ({
			entityId,
			properties: { ...properties },
		})),
	}));
