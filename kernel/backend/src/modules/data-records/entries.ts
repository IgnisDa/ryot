import { DataRecordEntry } from "@ryot-app/contract/modules/data-records/records";
import type { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import type { DefinitionSnapshot } from "@ryot-app/definitions/snapshot";
import { IMPORT_RECORD_MAX_BYTES } from "@ryot-app/plugin-backend-sdk/imports";
import { utf8ByteLength } from "@ryot-app/ts-utils/bytes";
import { Effect, Schema } from "effect";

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

const encodeEntry = Schema.encodeEffect(Schema.fromJsonString(DataRecordEntry));
const utf8 = new TextEncoder();

/** Room an entry's chunk item needs beyond the entry: intent fields and its key repeated. */
const entryItemBytes = (entry: DataRecordEntry) =>
	1024 + 6 * utf8ByteLength(entry.kind === "failure" ? entry.key : entry.record.key);

/**
 * The entries as the newline-delimited file a run reads. A record whose entry would not fit one
 * chunk item is a failure instead.
 */
export const encodeDataRecordEntries = Effect.fn("encodeDataRecordEntries")(function* (
	entries: ReadonlyArray<DataRecordEntry>,
) {
	const lines = yield* Effect.forEach(entries, (entry) =>
		Effect.gen(function* () {
			const line = yield* encodeEntry(entry);
			if (
				entry.kind === "failure" ||
				line.length * 3 + entryItemBytes(entry) <= IMPORT_RECORD_MAX_BYTES ||
				utf8ByteLength(line) + entryItemBytes(entry) <= IMPORT_RECORD_MAX_BYTES
			) {
				return line;
			}
			return yield* encodeEntry({ kind: "failure", key: entry.record.key, recordKind: entry.kind });
		}),
	);
	return utf8.encode(lines.map((line) => `${line}\n`).join(""));
});
