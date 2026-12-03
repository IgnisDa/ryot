import {
	DataDocumentEntityRecord,
	DataDocumentEventRecord,
	DataDocumentRelationshipRecord,
} from "@ryot-app/contract/modules/data-records/records";
import type { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import type { EntitySchemaReference } from "@ryot-app/contract/modules/plugins/references";
import type { AppSchema } from "@ryot-app/contract/schema/property-schema";
import { definitionLookup, type DefinitionSnapshot } from "@ryot-app/definitions/snapshot";
import { Schema } from "effect";

import { collectEmbeddedReferenceIds } from "./references";

export const DataGraphRecordSchema = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("entity"), record: DataDocumentEntityRecord }),
	Schema.Struct({ kind: Schema.Literal("relationship"), record: DataDocumentRelationshipRecord }),
	Schema.Struct({ kind: Schema.Literal("event"), record: DataDocumentEventRecord }),
]);

export type DataGraphRecord = typeof DataGraphRecordSchema.Type;

const dataGraphRecords = (document: DataJsonDocument): ReadonlyArray<DataGraphRecord> => [
	...document.entities.map((record) => ({ record, kind: "entity" as const })),
	...document.relationships.map((record) => ({ record, kind: "relationship" as const })),
	...document.events.map((record) => ({ record, kind: "event" as const })),
];

export const dataGraphPropertiesSchema = (
	item: DataGraphRecord,
	entitySchemasByKey: ReadonlyMap<string, EntitySchemaReference>,
	definitions: DefinitionSnapshot,
): AppSchema | undefined => {
	if (item.kind === "entity") {
		return definitionLookup(definitions).getEntitySchema(item.record.entitySchema)
			?.propertiesSchema;
	}
	if (item.kind === "relationship") {
		return definitionLookup(definitions).getRelationshipSchema(item.record.relationshipSchema)
			?.propertiesSchema;
	}
	const entitySchema = entitySchemasByKey.get(item.record.entityKey);
	return entitySchema
		? definitionLookup(definitions).getEntitySchema(entitySchema)?.eventSchemas[
				item.record.eventSchemaSlug
			]?.propertiesSchema
		: undefined;
};

export const dataGraphDependencies = (item: DataGraphRecord, schema: AppSchema | undefined) => {
	let entityKeys: Array<string>;
	if (item.kind === "event") {
		entityKeys = [
			item.record.entityKey,
			...(item.record.sessionEntityKey ? [item.record.sessionEntityKey] : []),
		];
	} else if (item.kind === "relationship") {
		entityKeys = [item.record.sourceEntityKey, item.record.targetEntityKey];
	} else {
		entityKeys = [];
	}
	const propertyRecords =
		schema && "properties" in item.record
			? [{ propertiesSchema: schema, properties: item.record.properties }]
			: [];
	return {
		relationshipKeys: collectEmbeddedReferenceIds(propertyRecords, "relationship-id"),
		entityKeys: [
			...new Set([...entityKeys, ...collectEmbeddedReferenceIds(propertyRecords, "entity-id")]),
		],
	};
};

/**
 * The document's records in an order that writes each after the records it references, preferring
 * entities, then relationships, then events among those ready, and those it refuses: every record when
 * a key repeats, or one with an unavailable schema, an unknown reference, or a reference cycle.
 */
export const validateRecords = (document: DataJsonDocument, definitions: DefinitionSnapshot) => {
	const records = dataGraphRecords(document);
	const entitySchemasByKey = new Map(
		document.entities.map(({ key, entitySchema }) => [key, entitySchema]),
	);
	const entityKeys = new Set(document.entities.map(({ key }) => key));
	const relationshipKeys = new Set(document.relationships.map(({ key }) => key));
	const allKeys = new Set<string>();
	const failures: Array<{ message: string; item: DataGraphRecord }> = [];
	const validRecords = new Map<
		string,
		{ item: DataGraphRecord; dependencies: ReadonlyArray<string> }
	>();
	for (const item of records) {
		if (allKeys.has(item.record.key)) {
			return {
				records: [],
				entitySchemasByKey,
				failures: records.map((record) => ({
					item: record,
					message: `Duplicate record key '${item.record.key}'`,
				})),
			};
		}
		allKeys.add(item.record.key);
		const schema = dataGraphPropertiesSchema(item, entitySchemasByKey, definitions);
		const dependencies = dataGraphDependencies(item, schema);
		const unknown =
			dependencies.entityKeys.find((key) => !entityKeys.has(key)) ??
			dependencies.relationshipKeys.find((key) => !relationshipKeys.has(key));
		if (!schema || unknown) {
			failures.push({
				item,
				message: unknown ? `Unknown reference '${unknown}'` : "Schema is unavailable",
			});
		} else {
			validRecords.set(item.record.key, {
				item,
				dependencies: [...new Set([...dependencies.entityKeys, ...dependencies.relationshipKeys])],
			});
		}
	}
	const ordered: DataGraphRecord[] = [];
	const emittedFailures = new Set(failures.map(({ item }) => item.record.key));
	const remainingDependencies = new Map<string, number>();
	const dependents = new Map<string, Array<string>>();
	for (const [key, entry] of validRecords) {
		const pendingDependencies = entry.dependencies.filter(
			(dependency) => validRecords.has(dependency) && !emittedFailures.has(dependency),
		);
		remainingDependencies.set(key, pendingDependencies.length);
		for (const dependency of pendingDependencies) {
			const dependencyDependents = dependents.get(dependency) ?? [];
			dependencyDependents.push(key);
			dependents.set(dependency, dependencyDependents);
		}
	}
	const queues: Record<"event" | "entity" | "relationship", Array<string>> = {
		event: [],
		entity: [],
		relationship: [],
	};
	const enqueue = (key: string) => {
		const entry = validRecords.get(key);
		if (entry) {
			queues[entry.item.kind].push(key);
		}
	};
	for (const key of validRecords.keys()) {
		if (remainingDependencies.get(key) === 0) {
			enqueue(key);
		}
	}
	const positions = { event: 0, entity: 0, relationship: 0 };
	for (;;) {
		const kind = (["entity", "relationship", "event"] as const).find(
			(candidate) => positions[candidate] < queues[candidate].length,
		);
		if (kind === undefined) {
			break;
		}
		const key = queues[kind][positions[kind]++];
		const entry = key === undefined ? undefined : validRecords.get(key);
		if (key === undefined || !entry) {
			continue;
		}
		ordered.push(entry.item);
		for (const dependent of dependents.get(key) ?? []) {
			const remaining = (remainingDependencies.get(dependent) ?? 0) - 1;
			remainingDependencies.set(dependent, remaining);
			if (remaining === 0) {
				enqueue(dependent);
			}
		}
	}
	const orderedKeys = new Set(ordered.map(({ record }) => record.key));
	for (const [key, entry] of validRecords) {
		if (!orderedKeys.has(key)) {
			failures.push({
				item: entry.item,
				message: "Cyclic record references cannot be created incrementally",
			});
		}
	}
	return { failures, records: ordered, entitySchemasByKey };
};
