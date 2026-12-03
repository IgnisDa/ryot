import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { sandboxScratchManifestSchema } from "@ryot-app/plugin-backend-sdk/filesystem";
import {
	type GenericImportFailure,
	type GenericImportWriteItem,
	importRecordReader,
	writeImportCapture,
} from "@ryot-app/plugin-backend-sdk/imports";
import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";
import { DataRecordEntry } from "@ryot-app/plugin-kit/schema";

import { DataJsonChunksInput } from "./data-json.sandbox";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	slug: "import.data-json-chunks",
	name: "Prepare data JSON chunks",
});

const DataJsonChunksOutput = Schema.Struct({
	...sandboxScratchManifestSchema.fields,
	...DataJsonChunksInput.fields,
	done: Schema.Boolean,
});

const sourceLabel = "data-json";
const pageBytes = 4 * 1024 * 1024;
const chunkBytes = 3 * 1024 * 1024;
const chunkItems = 1000;
/** Entities and relationships commit one by one, so their chunks stay small enough to show progress. */
const chunkRecordItems = 50;
const chunkOperations = 1000;
const eventsPerItem = 10;
/** An item repeats its record's key up to this many times beyond the entry line's own copy. */
const itemKeyCopies = 5;
const utf8 = new TextEncoder();
const units = { event: "events", entity: "entities", relationship: "relationships" } as const;
const encodeChunk = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ownerKey = (owner: GenericImportWriteItem["owner"]) =>
	owner === undefined || owner.kind === "kernel" ? owner?.kind : owner.pluginId;

type Chunk = {
	bytes: number;
	operations: number;
	recordItems: number;
	items: Array<GenericImportWriteItem>;
	failures: Array<GenericImportFailure>;
};

const emptyChunk = (): Chunk => ({
	bytes: 0,
	items: [],
	failures: [],
	operations: 0,
	recordItems: 0,
});

const outcomeOf = (kind: keyof typeof units) => ({ recordKind: kind, unit: units[kind] });

/** A record's item: an entity under its key as run key, a relationship naming its entities by run key. */
const recordItem = (
	entry: Exclude<DataRecordEntry, { readonly kind: "event" | "failure" }>,
	itemIndex: number,
): GenericImportWriteItem => {
	const { key } = entry.record;
	const fields = { itemIndex, events: [], sourceLabel, recordId: key, sourceIdentifier: key };
	if (entry.kind === "relationship") {
		const { record } = entry;
		return {
			...fields,
			entities: [],
			owner: record.relationshipSchema.owner,
			subjectEntityAlias: { runKey: record.sourceEntityKey },
			relationships: [
				{
					runKey: key,
					propertiesMode: "replace",
					properties: record.properties,
					outcome: outcomeOf("relationship"),
					operationId: `data:relationship:${key}`,
					sourceAlias: { runKey: record.sourceEntityKey },
					targetAlias: { runKey: record.targetEntityKey },
					relationshipSchemaSlug: record.relationshipSchema.slug,
					...(record.identityKey === undefined ? {} : { key: record.identityKey }),
				},
			],
		};
	}
	const { record } = entry;
	let intent: Pick<
		GenericImportWriteItem["entities"][number],
		"name" | "entityId" | "properties" | "existingOnly" | "providerResolution"
	>;
	if (record.kind === "custom") {
		intent = { name: record.name, properties: record.properties };
	} else if (record.kind === "existing") {
		intent = { name: "", properties: {}, existingOnly: true, entityId: record.entityId };
	} else {
		intent = {
			name: "",
			properties: {},
			existingOnly: true,
			providerResolution: {
				value: record.value,
				providerSlug: record.provider.slug,
				identifierType: record.identifierType,
			},
		};
	}
	return {
		...fields,
		relationships: [],
		subjectEntityAlias: key,
		owner: record.entitySchema.owner,
		entities: [
			{
				...intent,
				alias: key,
				runKey: key,
				outcome: outcomeOf("entity"),
				operationId: `data:entity:${key}`,
				entitySchemaSlug: record.entitySchema.slug,
			},
		],
	};
};

const eventIntent = (record: Extract<DataRecordEntry, { readonly kind: "event" }>["record"]) => ({
	outcome: outcomeOf("event"),
	properties: record.properties,
	occurredAt: record.occurredAt,
	operationId: `data:event:${record.key}`,
	eventSchemaSlug: record.eventSchemaSlug,
	entityAlias: { runKey: record.entityKey },
	attribution: { sourceLabel, recordId: record.key, sourceIdentifier: record.key },
	...(record.sessionEntityKey === undefined
		? {}
		: { sessionEntityAlias: { runKey: record.sessionEntityKey } }),
});

/**
 * Writes the chunks of one page of prepared records: a failure for each record validation refused,
 * an item for each entity and relationship, and the events of consecutive event records about
 * entities of one owner in shared items.
 */
export default defineActivity({
	manifest,
	input: DataJsonChunksInput,
	output: DataJsonChunksOutput,
	run: (input) =>
		Effect.gen(function* () {
			const read = importRecordReader(DataRecordEntry, 1024 * 1024);
			let { offset, records, failures } = input;
			const files: Array<{ readonly name: string; readonly contents: string }> = [];
			let written = 0;
			let chunk = emptyChunk();
			const flush = Effect.fnUntraced(function* () {
				if (chunk.items.length > 0 || chunk.failures.length > 0) {
					files.push({
						name: `chunk-${files.length}.json`,
						contents: yield* encodeChunk({ items: chunk.items, failures: chunk.failures }),
					});
					written += chunk.bytes;
				}
				chunk = emptyChunk();
			});
			const finish = Effect.fnUntraced(function* (done: boolean) {
				yield* flush();
				return {
					output: { ...(yield* writeImportCapture(files)), done, offset, records, failures },
				};
			});
			for (;;) {
				const next = yield* read("records", offset);
				if (next === null) {
					return yield* finish(true);
				}
				const { record: entry } = next;
				const last = chunk.items.at(-1);
				const appendsEvent =
					entry.kind === "event" &&
					last !== undefined &&
					last.events.length > 0 &&
					last.events.length < eventsPerItem &&
					ownerKey(last.owner) === ownerKey(entry.owner);
				const key = entry.kind === "failure" ? entry.key : entry.record.key;
				const size = next.next - offset + 512 + itemKeyCopies * utf8.encode(key).byteLength;
				const full =
					chunk.bytes + size > chunkBytes ||
					chunk.operations === chunkOperations ||
					(entry.kind === "failure"
						? chunk.failures.length === chunkItems
						: (!appendsEvent && chunk.items.length === chunkItems) ||
							(entry.kind !== "event" && chunk.recordItems === chunkRecordItems));
				if (full) {
					yield* flush();
				}
				if (written + chunk.bytes + size > pageBytes && (files.length > 0 || chunk.bytes > 0)) {
					return yield* finish(false);
				}
				chunk.bytes += size;
				chunk.operations++;
				offset = next.next;
				if (entry.kind === "failure") {
					const { recordKind } = entry;
					chunk.failures.push({
						recordKind,
						sourceLabel,
						recordId: key,
						itemIndex: records,
						sourceIdentifier: key,
						unit: units[recordKind],
						stage: "input_transformation",
						message: "The record failed validation",
						operationId: `data-plan:${failures}:${key}`,
					});
					failures++;
				} else if (entry.kind === "event") {
					const intent = eventIntent(entry.record);
					const previous = full ? undefined : last;
					if (appendsEvent && previous !== undefined) {
						chunk.items[chunk.items.length - 1] = {
							...previous,
							events: [...previous.events, intent],
						};
					} else {
						chunk.items.push({
							sourceLabel,
							entities: [],
							events: [intent],
							relationships: [],
							itemIndex: records,
							owner: entry.owner,
							recordId: entry.record.key,
							sourceIdentifier: entry.record.key,
							subjectEntityAlias: { runKey: entry.record.entityKey },
						});
					}
					records++;
				} else {
					chunk.items.push(recordItem(entry, records));
					chunk.recordItems++;
					records++;
				}
			}
		}),
});
