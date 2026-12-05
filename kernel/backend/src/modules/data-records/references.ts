import { type AssetLocator, ManagedAssetLocator } from "@ryot-app/contract/modules/assets/schemas";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import type { AppPropertyDefinition, AppSchema } from "@ryot-app/contract/schema/property-schema";
import { isObjectRecord, isUnknownArray } from "@ryot-app/ts-utils/predicates";
import { Effect, Schema } from "effect";

import { managedAssetLocatorKey } from "#lib/domain/managed-asset-locators";

export type PropertyReference = {
	readonly value: JsonValue;
	readonly required: boolean;
	readonly topLevel: boolean;
	readonly kind: "event-id" | "entity-id" | "relationship-id";
};
type JsonObject = Record<string, JsonValue>;

type ReferenceMap = ReadonlyMap<string, string>;

export const isJsonObject = (value: unknown): value is JsonObject => isObjectRecord(value);

const isManagedAssetLocator = Schema.is(ManagedAssetLocator);

export class DataReferenceError extends Schema.TaggedError<
	DataReferenceError,
	{ readonly brand: unique symbol }
>()("DataReferenceError", {
	message: Schema.String,
	code: Schema.Literals(["missing_reference_mapping", "invalid_entry"]),
}) {}

export const requiredReference = (
	mapping: ReferenceMap,
	id: string,
	kind: "asset" | "entity" | "relationship",
) => {
	const replacement = mapping.get(id);
	return replacement === undefined
		? Effect.fail(
				new DataReferenceError({
					code: "missing_reference_mapping",
					message: `Missing ${kind} reference mapping for '${id}'`,
				}),
			)
		: Effect.succeed(replacement);
};

const visitReferenceFields = (
	definition: AppPropertyDefinition<unknown>,
	value: unknown,
	visit: (kind: PropertyReference["kind"], value: unknown) => void,
) => {
	if (
		definition.type === "string" &&
		definition.reference &&
		definition.reference.kind !== "entity-source"
	) {
		visit(definition.reference.kind, value);
		return;
	}
	if (definition.type === "object" && isJsonObject(value)) {
		for (const [key, child] of Object.entries(definition.properties)) {
			visitReferenceFields(child, value[key], visit);
		}
		return;
	}
	if (definition.type === "array" && isUnknownArray(value)) {
		for (const item of value) {
			visitReferenceFields(definition.items, item, visit);
		}
	}
};

/** Every value in a schema-declared entity, relationship or event reference field, at any depth. */
export const referenceFieldValues = (
	properties: Readonly<Record<string, unknown>>,
	schema: AppSchema<unknown>,
) => {
	const values: Array<{ readonly value: unknown; readonly kind: PropertyReference["kind"] }> = [];
	for (const [key, definition] of Object.entries(schema.fields)) {
		visitReferenceFields(definition, properties[key], (kind, value) =>
			values.push({ kind, value }),
		);
	}
	return values;
};

export const collectEmbeddedReferenceIds = (
	records: ReadonlyArray<{
		readonly propertiesSchema: AppSchema<unknown>;
		readonly properties: Readonly<Record<string, unknown>>;
	}>,
	kind: "event-id" | "entity-id" | "relationship-id",
) => {
	const ids = new Set<string>();
	for (const { properties, propertiesSchema } of records) {
		for (const reference of referenceFieldValues(properties, propertiesSchema)) {
			if (reference.kind === kind && typeof reference.value === "string") {
				ids.add(reference.value);
			}
		}
	}
	return [...ids].sort();
};

export const collectEmbeddedEntityIds = (
	records: Parameters<typeof collectEmbeddedReferenceIds>[0],
) => collectEmbeddedReferenceIds(records, "entity-id");

const mapPropertyReferences = <E, R>(
	definition: AppPropertyDefinition<unknown>,
	value: JsonValue,
	topLevel: boolean,
	map: (reference: PropertyReference) => Effect.Effect<JsonValue | undefined, E, R>,
): Effect.Effect<JsonValue | undefined, E, R> =>
	Effect.gen(function* () {
		if (
			definition.type === "string" &&
			definition.reference &&
			definition.reference.kind !== "entity-source"
		) {
			return yield* map({
				value,
				topLevel,
				kind: definition.reference.kind,
				required: definition.reference.required === true,
			});
		}
		if (definition.type === "object" && isJsonObject(value)) {
			const mapped: JsonObject = { ...value };
			for (const [key, child] of Object.entries(definition.properties)) {
				const childValue = value[key];
				if (childValue !== undefined) {
					mapped[key] = (yield* mapPropertyReferences(child, childValue, false, map)) ?? childValue;
				}
			}
			return mapped;
		}
		if (definition.type === "array" && isUnknownArray(value)) {
			const mapped: JsonValue[] = [];
			for (const item of value) {
				mapped.push((yield* mapPropertyReferences(definition.items, item, false, map)) ?? item);
			}
			return mapped;
		}
		return value;
	});

/** Maps every value in a schema-declared entity, relationship or event reference field; `undefined` removes a top-level property. */
export const mapReferences = <E, R>(
	properties: JsonObject,
	schema: AppSchema<unknown>,
	map: (reference: PropertyReference) => Effect.Effect<JsonValue | undefined, E, R>,
): Effect.Effect<JsonObject, E, R> =>
	Effect.gen(function* () {
		const mapped: JsonObject = { ...properties };
		for (const [key, definition] of Object.entries(schema.fields)) {
			const property = properties[key];
			if (property !== undefined) {
				const next = yield* mapPropertyReferences(definition, property, true, map);
				if (next === undefined) {
					delete mapped[key];
				} else {
					mapped[key] = next;
				}
			}
		}
		return mapped;
	});

const missingEventReference = (id: string) =>
	new DataReferenceError({
		code: "missing_reference_mapping",
		message: `Missing event reference mapping for '${id}'`,
	});

export const rewritePropertyReferences = Effect.fn(function* (
	value: JsonObject,
	schema: AppSchema<unknown>,
	entityIds: ReferenceMap,
	relationshipIds: ReferenceMap,
	eventId?: (id: string) => string | undefined,
) {
	return yield* mapReferences(
		value,
		schema,
		(reference): Effect.Effect<JsonValue | undefined, DataReferenceError> => {
			const id = reference.value;
			if (typeof id !== "string") {
				return Effect.succeed(id);
			}
			if (reference.kind === "event-id") {
				const replacement = eventId?.(id);
				if (replacement !== undefined) {
					return Effect.succeed(replacement);
				}
				return eventId && reference.topLevel
					? Effect.undefined
					: Effect.fail(missingEventReference(id));
			}
			const kind = reference.kind === "entity-id" ? "entity" : "relationship";
			const mapping = kind === "entity" ? entityIds : relationshipIds;
			const replacement = mapping.get(id);
			if (replacement !== undefined) {
				return Effect.succeed(replacement);
			}
			return reference.required ? requiredReference(mapping, id, kind) : Effect.succeed(id);
		},
	);
});

const readAssetLocator = (value: JsonValue): null | AssetLocator => {
	if (!isJsonObject(value)) {
		return null;
	}
	if (value["type"] === "remote" && typeof value["url"] === "string") {
		return { type: "remote", url: value["url"] };
	}
	if (isManagedAssetLocator(value)) {
		return { key: value.key, type: value.type };
	}
	return null;
};

const rewritePropertyAssets = (
	definition: AppPropertyDefinition<unknown>,
	value: JsonValue,
	locators: ReadonlyMap<string, AssetLocator>,
): Effect.Effect<JsonValue, DataReferenceError> =>
	Effect.gen(function* () {
		if (definition.type === "object") {
			if (definition.validation?.asset === true) {
				const locator = readAssetLocator(value);
				if (locator === null) {
					return yield* new DataReferenceError({
						code: "invalid_entry",
						message: "Invalid managed asset locator",
					});
				}
				if (locator.type === "remote") {
					return value;
				}
				const key = managedAssetLocatorKey(locator);
				const replacement = locators.get(key);
				if (replacement === undefined) {
					return yield* new DataReferenceError({
						code: "missing_reference_mapping",
						message: `Missing asset reference mapping for '${key}'`,
					});
				}
				return replacement;
			}
			if (!isJsonObject(value)) {
				return value;
			}
			const rewritten: JsonObject = { ...value };
			for (const [key, child] of Object.entries(definition.properties)) {
				const childValue = value[key];
				if (childValue !== undefined) {
					rewritten[key] = yield* rewritePropertyAssets(child, childValue, locators);
				}
			}
			return rewritten;
		}
		if (definition.type === "array" && isUnknownArray(value)) {
			const rewritten: JsonValue[] = [];
			for (const item of value) {
				rewritten.push(yield* rewritePropertyAssets(definition.items, item, locators));
			}
			return rewritten;
		}
		return value;
	});

export const rewriteManagedAssetLocators = Effect.fn(function* (
	value: JsonObject,
	schema: AppSchema<unknown>,
	locators: ReadonlyMap<string, AssetLocator>,
) {
	const rewritten: JsonObject = { ...value };
	for (const [key, definition] of Object.entries(schema.fields)) {
		const property = value[key];
		if (property !== undefined) {
			rewritten[key] = yield* rewritePropertyAssets(definition, property, locators);
		}
	}
	return rewritten;
});
