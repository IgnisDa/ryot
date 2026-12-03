import type { DataRecordEntry } from "@ryot-app/contract/modules/data-records/records";
import type { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import type { DefinitionSnapshot } from "@ryot-app/definitions/snapshot";
import { Effect } from "effect";

import { mapReferences } from "./references";
import { dataGraphPropertiesSchema, validateRecords } from "./validate";

/**
 * The document as entries in the order a run writes them: the records validation refuses, then the
 * others, each document key in a reference field named as `{ runKey }`.
 */
export const dataRecordEntries = Effect.fn("dataRecordEntries")(function* (
	document: DataJsonDocument,
	definitions: DefinitionSnapshot,
) {
	const plan = validateRecords(document, definitions);
	const failures = plan.failures.map(({ item }): DataRecordEntry => ({
		kind: "failure",
		key: item.record.key,
		recordKind: item.kind,
	}));
	const records = yield* Effect.forEach(plan.records, (item) =>
		Effect.gen(function* () {
			const schema = dataGraphPropertiesSchema(item, plan.entitySchemasByKey, definitions);
			const properties =
				schema && "properties" in item.record
					? yield* mapReferences(item.record.properties, schema, ({ value }) =>
							Effect.succeed(typeof value === "string" ? { runKey: value } : value),
						)
					: undefined;
			if (item.kind === "event") {
				const owner = plan.entitySchemasByKey.get(item.record.entityKey)?.owner;
				if (owner === undefined) {
					return yield* Effect.die("A validated event names no entity record");
				}
				return {
					owner,
					kind: "event",
					record: { ...item.record, ...(properties === undefined ? {} : { properties }) },
				} satisfies DataRecordEntry;
			}
			if (item.kind === "relationship") {
				return {
					kind: "relationship",
					record: { ...item.record, ...(properties === undefined ? {} : { properties }) },
				} satisfies DataRecordEntry;
			}
			return {
				kind: "entity",
				record:
					item.record.kind === "custom" && properties !== undefined
						? { ...item.record, properties }
						: item.record,
			} satisfies DataRecordEntry;
		}),
	);
	return [...failures, ...records];
});
