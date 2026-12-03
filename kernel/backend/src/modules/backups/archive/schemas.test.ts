import { expect, it } from "bun:test";

import { assert } from "@ryot-app/testing/assert";
import { isObjectRecord } from "@ryot-app/ts-utils/predicates";
import type { Schema } from "effect";

import { BackupArchiveError } from "./error";
import { ARCHIVE_CODECS } from "./schemas";
import { decodeArchiveJson, encodeArchiveJsonLine } from "./streaming";

const timestamp = "2024-01-02T03:04:05.000Z";
const rows = {
	"entities.ndjson": [
		`{"id":"book","name":"Book","provider":{"pluginKey":"media","providerSlug":"catalog"},"createdAt":"${timestamp}","updatedAt":"${timestamp}","entitySchemaSlug":"book","properties":{"b":1,"a":[1,{"z":1}]},"externalId":"42","populatedAt":"${timestamp}","entitySchemaPluginKey":"media"}`,
	],
	"relationships.ndjson": [
		`{"id":"wrote","sourceEntityId":"author","targetEntityId":"book","createdAt":"${timestamp}","relationshipSchemaSlug":"wrote","scope":"user","properties":{},"relationshipSchemaPluginKey":null}`,
		`{"id":"in","sourceEntityId":"book","targetEntityId":"series","createdAt":"${timestamp}","relationshipSchemaSlug":"in","key":"first","scope":"global","properties":{"a":1},"relationshipSchemaPluginKey":"media"}`,
	],
	"events.ndjson": [
		`{"id":"read","orderKey":"0001","orderCreatedAt":"${timestamp}","eventSchemaSlug":"read","occurredAt":"${timestamp}","properties":{},"entityId":"book","createdAt":"${timestamp}","updatedAt":"${timestamp}","sessionEntityId":null,"eventSchemaPluginKey":"media"}`,
		`{"id":"logged","orderKey":"0002","orderCreatedAt":"${timestamp}","eventSchemaSlug":"logged","occurredAt":"${timestamp}","properties":{"a":1},"entityId":"book","createdAt":"${timestamp}","updatedAt":"${timestamp}","sessionEntityId":"shelf","eventSchemaPluginKey":null}`,
	],
	"entity-dependencies.ndjson": [
		`{"id":"author","name":"Author","provider":null,"identity":{"kind":"unmanaged"},"entitySchemaSlug":"person","externalId":null,"entitySchemaPluginKey":null,"createdAt":"${timestamp}","updatedAt":"${timestamp}","kind":"snapshot","properties":{"a":1},"populatedAt":null,"translations":[{"language":"de","createdAt":"${timestamp}","updatedAt":"${timestamp}","name":null,"properties":{"a":2},"populatedAt":null}]}`,
		`{"id":"series","name":"Series","provider":{"pluginKey":"media","providerSlug":"catalog"},"identity":{"pluginKey":"media","providerSlug":"catalog","kind":"provider"},"entitySchemaSlug":"series","externalId":"7","entitySchemaPluginKey":"media","kind":"provider-reference"}`,
		`{"id":"shelf","name":"Shelf","provider":null,"identity":{"pluginKey":"media","externalId":"shelf","entitySchemaSlug":"shelf","kind":"bootstrap"},"entitySchemaSlug":"shelf","externalId":"shelf","entitySchemaPluginKey":"media","kind":"bootstrap-reference"}`,
	],
} as const;

const expectRows = <A, I>(
	path: keyof typeof rows,
	codec: Schema.Codec<A, I>,
	lines: ReadonlyArray<string>,
) => {
	for (const line of lines) {
		const row: unknown = JSON.parse(line);
		assert(isObjectRecord(row));
		const decoded = decodeArchiveJson(codec, row, path);
		expect(JSON.stringify(decoded)).toBe(line);
		expect(new TextDecoder().decode(encodeArchiveJsonLine(codec, decoded, path))).toBe(`${line}\n`);
		for (const invalid of [
			{ ...row, id: "" },
			{ ...row, restore: {} },
		]) {
			expect(() => decodeArchiveJson(codec, invalid, path)).toThrow(
				new BackupArchiveError({ path, reason: "invalid_entry", message: `Invalid ${path}` }),
			);
		}
	}
};

it("decodes archived data rows through their shared records and refuses what those refuse", () => {
	expectRows("entities.ndjson", ARCHIVE_CODECS["entities.ndjson"], rows["entities.ndjson"]);
	expectRows(
		"entity-dependencies.ndjson",
		ARCHIVE_CODECS["entity-dependencies.ndjson"],
		rows["entity-dependencies.ndjson"],
	);
	expectRows(
		"relationships.ndjson",
		ARCHIVE_CODECS["relationships.ndjson"],
		rows["relationships.ndjson"],
	);
	expectRows("events.ndjson", ARCHIVE_CODECS["events.ndjson"], rows["events.ndjson"]);
});
