import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { decodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import { isJsonObject, type JsonValue } from "@ryot-io/contract/schema/json";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Effect, Result } from "effect";

import {
	type DataReferenceError,
	requiredReference,
	rewritePropertyReferences,
} from "#modules/data-records/references";

import { archiveError } from "./error";
import type { ArchiveEvent, ArchiveRecords, ArchiveRelationship } from "./schemas";

type JsonObject = Record<string, JsonValue>;
type ReferenceMap = ReadonlyMap<string, string>;

const archiveReferenceError = (error: DataReferenceError) =>
	archiveError(error.code, error.message);

const requiredArchiveReference = (
	mapping: ReferenceMap,
	id: string,
	kind: "asset" | "entity" | "relationship",
) => requiredReference(mapping, id, kind).pipe(Effect.mapError(archiveReferenceError));

export const collectMetadataPluginKeys = (
	records: Pick<ArchiveRecords, "installations" | "privatePlugins">,
) => {
	const referenced = new Set<string>();
	const add = (key: null | string) => {
		if (key !== null) {
			referenced.add(key);
		}
	};
	for (const plugin of records.privatePlugins) {
		for (const dependency of Object.values(plugin.manifest.dependencies ?? {})) {
			add(pluginPackageKey(dependency));
		}
		for (const view of plugin.manifest.savedViews) {
			for (const [name, property] of Object.entries(view.dataSources?.parameters?.fields ?? {})) {
				if (property.type !== "string" || property.reference?.kind !== "entity-source") {
					continue;
				}
				const value = Object.hasOwn(view.arguments ?? {}, name)
					? view.arguments?.[name]
					: property.defaultValue;
				if (typeof value !== "string") {
					continue;
				}
				const source = Result.getOrThrow(decodeEntitySourceReference(value));
				if (source.kind === "saved-view" && source.reference.kind === "plugin") {
					add(source.reference.pluginId);
				}
			}
		}
	}
	for (const installation of records.installations) {
		add(installation.packageKey);
	}
	return referenced;
};

export const collectReferencedPluginKeys = (records: ArchiveRecords) => {
	const referenced = collectMetadataPluginKeys(records);
	const add = (key: null | string) => {
		if (key !== null) {
			referenced.add(key);
		}
	};
	for (const integration of records.integrations) {
		add(integration.packageKey);
	}
	for (const entity of records.entities) {
		add(entity.entitySchemaPluginKey);
		add(entity.provider?.pluginKey ?? null);
	}
	for (const entity of records.entityDependencies) {
		add(entity.entitySchemaPluginKey);
		add(entity.provider?.pluginKey ?? null);
		if (entity.identity.kind !== "unmanaged") {
			add(entity.identity.pluginKey);
		}
	}
	for (const relationship of records.relationships) {
		add(relationship.relationshipSchemaPluginKey);
	}
	for (const override of records.calendarSourceOverrides) {
		add(override.pluginKey);
	}
	for (const subscription of records.notificationSubscriptions) {
		add(subscription.signalSchemaPluginKey);
	}
	return referenced;
};

export const rewriteRelationshipReferences = Effect.fn(function* (
	relationship: ArchiveRelationship,
	entityIds: ReferenceMap,
) {
	const sourceEntityId = yield* requiredArchiveReference(
		entityIds,
		relationship.sourceEntityId,
		"entity",
	);
	const targetEntityId = yield* requiredArchiveReference(
		entityIds,
		relationship.targetEntityId,
		"entity",
	);
	return { ...relationship, sourceEntityId, targetEntityId };
});

export const rewriteEventReferences = Effect.fn(function* (
	event: ArchiveEvent,
	propertiesSchema: PropertySchema<unknown>,
	entityIds: ReferenceMap,
	relationshipIds: ReferenceMap,
	eventId: (id: string) => string | undefined,
) {
	const entityId = yield* requiredArchiveReference(entityIds, event.entityId, "entity");
	const sessionEntityId =
		event.sessionEntityId === null
			? null
			: yield* requiredArchiveReference(entityIds, event.sessionEntityId, "entity");
	const properties = yield* rewritePropertyReferences(
		event.properties,
		propertiesSchema,
		entityIds,
		relationshipIds,
		eventId,
	).pipe(Effect.mapError(archiveReferenceError));
	return { ...event, entityId, properties, sessionEntityId };
});

export const rewriteAssetLocatorForArchive = (
	locator: AssetLocator,
	sha256: string,
): AssetLocator => (locator.type === "remote" ? locator : { key: sha256, type: locator.type });

export const escapePointer = (value: string) => value.replaceAll("~", "~0").replaceAll("/", "~1");

const redactProperty = (
	definition: AppPropertyDefinition<unknown>,
	value: JsonValue,
	path: string,
	paths: string[],
): JsonValue => {
	if (definition.type === "object" && isJsonObject(value)) {
		return redactFields(definition.properties, value, path, paths);
	}
	if (definition.type === "array" && isUnknownArray(value)) {
		if (definition.items.secret === true) {
			for (let index = 0; index < value.length; index += 1) {
				paths.push(`${path}/${index}`);
			}
			return [];
		}
		return value.map((item, index) =>
			redactProperty(definition.items, item, `${path}/${index}`, paths),
		);
	}
	return value;
};

const redactFields = (
	fields: PropertySchema<unknown>["fields"],
	value: JsonObject,
	path: string,
	paths: string[],
) => {
	const redacted: JsonObject = { ...value };
	for (const [key, definition] of Object.entries(fields)) {
		const childPath = `${path}/${escapePointer(key)}`;
		if (
			definition.secret === true ||
			(definition.type === "string" && definition.format?.kind === "oauth-connection")
		) {
			if (Object.hasOwn(value, key)) {
				Reflect.deleteProperty(redacted, key);
				paths.push(childPath);
			}
		} else if (value[key] !== undefined) {
			redacted[key] = redactProperty(definition, value[key], childPath, paths);
		}
	}
	return redacted;
};

export const redactSchemaSecrets = (
	value: JsonObject,
	schema: PropertySchema<unknown>,
	basePath = "",
) => {
	const redactions: string[] = [];
	const redacted = redactFields(schema.fields, value, basePath, redactions);
	return { redacted, redactions };
};
