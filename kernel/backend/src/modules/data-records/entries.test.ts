import { expect } from "bun:test";

import { UPLOAD_MAX_FILE_BYTES } from "@ryot-app/contract/modules/assets/upload-policy";
import { DataRecordEntry } from "@ryot-app/contract/modules/data-records/records";
import type { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import { EntitySchemaSlug, PluginId } from "@ryot-app/contract/schema/brands";
import { buildDefinitionSnapshot } from "@ryot-app/definitions/snapshot";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { decodeDataJsonDocument, maximumDocumentBytes } from "./decoder";
import { dataRecordEntries, encodeDataRecordEntries } from "./entries";

const pluginId = "fixture-plugin-0123456789abcdef0123456789";

const definitions = buildDefinitionSnapshot({
	savedViews: [],
	signalSchemas: [],
	calendarSources: [],
	relationshipSchemas: [],
	entitySchemas: [
		{
			pluginId,
			icon: "file",
			slug: "record",
			name: { key: "test.record" },
			propertiesSchema: {
				fields: { note: { label: "Note", type: "string", description: "Free text" } },
			},
			eventSchemas: [
				{ pluginId, slug: "r", name: { key: "test.recorded" }, propertiesSchema: { fields: {} } },
			],
		},
	],
});

const entity = (key: string, note: string): DataJsonDocument["entities"][number] => ({
	key,
	name: key,
	kind: "custom",
	properties: { note },
	entitySchema: {
		slug: EntitySchemaSlug.make("record"),
		owner: { kind: "plugin", pluginId: PluginId.make(pluginId) },
	},
});

const event = (key: string): DataJsonDocument["events"][number] => ({
	key,
	entityKey: "e",
	properties: {},
	eventSchemaSlug: "r",
	occurredAt: "2024-01-01T00:00:00Z",
});

const entryKinds = (bytes: Uint8Array) =>
	Effect.forEach(
		new TextDecoder()
			.decode(bytes)
			.split("\n")
			.filter((line) => line !== ""),
		(line) =>
			Effect.map(Schema.decodeEffect(Schema.fromJsonString(DataRecordEntry))(line), (entry) => [
				entry.kind,
				entry.kind === "failure" ? entry.key : entry.record.key,
			]),
	);

it.effect(
	"prepares every record of a document at the document size limit, past the stored file size",
	() =>
		Effect.gen(function* () {
			const head = stableStringify({ events: [], relationships: [], entities: [entity("e", "")] });
			const eventBytes = stableStringify(event("0000000")).length + 1;
			const count = Math.floor((maximumDocumentBytes - head.length) / eventBytes);
			const events = Array.from({ length: count }, (_, index) =>
				event(index.toString(36).padStart(7, "0")),
			);
			const rawBody = stableStringify({ events, relationships: [], entities: [entity("e", "")] });
			expect(new TextEncoder().encode(rawBody).byteLength).toBeLessThanOrEqual(
				maximumDocumentBytes,
			);
			expect(maximumDocumentBytes - rawBody.length).toBeLessThan(eventBytes * 2);
			const document = yield* decodeDataJsonDocument(rawBody);
			const bytes = yield* encodeDataRecordEntries(yield* dataRecordEntries(document, definitions));
			expect(bytes.byteLength).toBeGreaterThan(UPLOAD_MAX_FILE_BYTES);
			const kinds = yield* entryKinds(bytes);
			expect(kinds).toHaveLength(count + 1);
			expect(kinds.filter(([kind]) => kind === "failure")).toEqual([]);
		}),
	120_000,
);

it.effect("fails a record whose entry does not fit one chunk item and keeps the others", () =>
	Effect.gen(function* () {
		const entries = yield* dataRecordEntries(
			{
				relationships: [],
				events: [event("a"), { ...event("b"), entityKey: "large" }],
				entities: [entity("e", "small"), entity("large", "x".repeat(3 * 1024 * 1024))],
			},
			definitions,
		);
		expect(yield* entryKinds(yield* encodeDataRecordEntries(entries))).toEqual([
			["entity", "e"],
			["failure", "large"],
			["event", "a"],
			["event", "b"],
		]);
	}),
);
