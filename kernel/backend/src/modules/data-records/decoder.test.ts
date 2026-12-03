import { expect, it } from "bun:test";

import { Effect } from "effect";

import { DataRecordsDecodeError, decodeDataJsonDocument } from "./decoder";

const timestamp = "2024-01-02T03:04:05.000Z";
const kernel = { kind: "kernel" };
const entity = {
	key: "book",
	name: "Book",
	kind: "custom",
	properties: {},
	entitySchema: { owner: kernel, slug: "record" },
};
const relationship = {
	key: "link",
	properties: {},
	sourceEntityKey: "book",
	targetEntityKey: "book",
	relationshipSchema: { slug: "link", owner: kernel },
};
const event = {
	key: "read",
	properties: {},
	entityKey: "book",
	occurredAt: timestamp,
	eventSchemaSlug: "recorded",
};

const decode = (document: {
	readonly events?: ReadonlyArray<object>;
	readonly entities?: ReadonlyArray<object>;
	readonly relationships?: ReadonlyArray<object>;
}) =>
	decodeDataJsonDocument(
		JSON.stringify({
			events: document.events ?? [event],
			entities: document.entities ?? [entity],
			relationships: document.relationships ?? [relationship],
		}),
	);

it("decodes a document of shared records without restore fields", () => {
	const document: unknown = Effect.runSync(decode({}));
	expect(document).toEqual({ events: [event], entities: [entity], relationships: [relationship] });
});

it("refuses a document whose records carry fields only a backup restores", () => {
	for (const document of [
		{
			entities: [
				{
					...entity,
					restore: {
						provider: null,
						externalId: null,
						populatedAt: null,
						createdAt: timestamp,
						updatedAt: timestamp,
					},
				},
			],
		},
		{
			entities: [
				{
					key: "book",
					name: "Book",
					kind: "reference",
					entitySchema: entity.entitySchema,
					restore: {
						provider: null,
						externalId: "book",
						dependency: {
							kind: "bootstrap-reference",
							identity: {
								pluginKey: "p",
								kind: "bootstrap",
								externalId: "book",
								entitySchemaSlug: "record",
							},
						},
					},
				},
			],
		},
		{ relationships: [{ ...relationship, restore: { scope: "user", createdAt: timestamp } }] },
		{
			events: [
				{
					...event,
					restore: {
						owner: kernel,
						orderKey: "0001",
						createdAt: timestamp,
						updatedAt: timestamp,
						orderCreatedAt: timestamp,
					},
				},
			],
		},
	]) {
		expect(Effect.runSync(Effect.flip(decode(document)))).toBeInstanceOf(DataRecordsDecodeError);
	}
});
