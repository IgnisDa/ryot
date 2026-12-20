import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";
import { Result, Schema } from "effect";

import { PropertySchema } from "../../schema/property-schema";
import { parsePropertyValuesSafe } from "../../schema/property-values";
import {
	collectionFieldsToPropertySchema,
	decodeCollectionFields,
	type KeyedCollectionField,
} from "./fields";
import { CreateCollectionBody, UpdateCollectionBody } from "./schemas";

const everyFieldType: ReadonlyArray<KeyedCollectionField> = [
	{
		key: "note",
		type: "text",
		label: "Note",
		required: true,
		description: "Note",
		defaultValue: "none",
		suggestions: ["none", "some"],
	},
	{ key: "score", label: "Score", type: "number", required: false, defaultValue: 4.5 },
	{ key: "owned", label: "Owned", type: "boolean", required: false, defaultValue: false },
	{
		type: "date",
		key: "Owned On",
		required: false,
		label: "Owned On",
		description: "When",
		defaultValue: "2026-01-01",
	},
	{
		required: false,
		type: "datetime",
		key: "checked-at",
		label: "Checked At",
		defaultValue: "2026-01-01T00:00:00Z",
	},
	{
		key: "size",
		label: "Size",
		type: "choice",
		required: true,
		defaultValue: "Small",
		choices: ["Small", "Large"],
	},
	{
		key: "moods",
		label: "Moods",
		required: false,
		type: "multi-choice",
		defaultValue: ["Calm"],
		choices: ["Calm", "Loud"],
	},
	{
		key: "tags",
		label: "Tags",
		required: false,
		type: "text-list",
		defaultValue: ["a"],
		suggestions: ["a", "b"],
	},
];

describe("collection field model", () => {
	it("reloads all eight declarations in order without losing equal descriptions or keys", () => {
		const fields = everyFieldType.toReversed();
		expect(decodeCollectionFields(JSON.parse(JSON.stringify(fields)))).toEqual(
			Result.succeed(fields),
		);
		const schema = collectionFieldsToPropertySchema(fields);
		expect(Result.isSuccess(Schema.decodeResult(PropertySchema)(schema))).toBe(true);
		expect(schema.unknownKeys).toBe("strict");
		expect(Object.keys(schema.fields)).toEqual(fields.map(({ key }) => key));
		expect(Object.values(schema.fields).map(({ position }) => position)).toEqual(
			fields.map((_, position) => position),
		);
	});

	it("accepts any number of fields", () => {
		const fields = Array.from({ length: 200 }, (_, index) => ({
			required: false,
			key: `field-${index}`,
			type: "text" as const,
			label: `Field ${index}`,
		}));
		expect(decodeCollectionFields(fields)).toEqual(Result.succeed(fields));
	});

	it("accepts values outside a text field's suggestions", () => {
		const [note] = everyFieldType;
		const tags = everyFieldType.at(-1);
		assert(note && tags);
		const parsed = parsePropertyValuesSafe({
			properties: { tags: ["c"], note: "other" },
			propertiesSchema: collectionFieldsToPropertySchema([note, tags]),
		});
		expect(parsed.success).toBe(true);
	});

	it("defaults absent descriptions only in the compiled schema", () => {
		const fields = [{ key: "note", type: "text", label: "Note", required: false }] as const;
		expect(decodeCollectionFields(fields)).toEqual(Result.succeed(fields));
		expect(collectionFieldsToPropertySchema(fields).fields["note"]?.description).toBe("Note");
	});

	it.each([
		["missing keys", [{ label: "A", type: "text", required: false }]],
		["unknown properties", [{ ...everyFieldType[0], position: 0 }]],
		["compiled schemas", collectionFieldsToPropertySchema(everyFieldType)],
		["null", null],
		["duplicate keys", [everyFieldType[0], everyFieldType[0]]],
		["reserved keys", [{ ...everyFieldType[0], key: "rank" }]],
		["unsafe keys", [{ ...everyFieldType[0], key: "__proto__" }]],
		["blank keys", [{ ...everyFieldType[0], key: " " }]],
		["blank labels", [{ ...everyFieldType[0], label: "" }]],
		["unnormalized labels", [{ ...everyFieldType[0], label: " A " }]],
		["blank descriptions", [{ ...everyFieldType[0], description: "" }]],
		["invalid defaults", [{ ...everyFieldType[0], defaultValue: false }]],
		[
			"invalid dates",
			[{ key: "date", type: "date", label: "Date", required: false, defaultValue: "bad" }],
		],
		["missing choices", [{ key: "a", label: "A", type: "choice", required: false }]],
		[
			"duplicate choices",
			[{ key: "a", label: "A", type: "choice", required: false, choices: ["x", "x"] }],
		],
		[
			"unlisted defaults",
			[
				{
					key: "a",
					label: "A",
					type: "choice",
					choices: ["x"],
					required: false,
					defaultValue: "y",
				},
			],
		],
		["wrong choices", [{ ...everyFieldType[0], choices: ["x"] }]],
		["duplicate suggestions", [{ ...everyFieldType[0], suggestions: ["x", "x"] }]],
		["unnormalized suggestions", [{ ...everyFieldType[0], suggestions: [" x "] }]],
		["suggestions on choices", [{ ...everyFieldType[5], suggestions: ["Small"] }]],
	])("rejects stored declarations with %s", (_name, input) => {
		expect(Result.isFailure(decodeCollectionFields(input))).toBe(true);
	});
});

describe("collection wire bodies", () => {
	it("accepts names and descriptions of any length", () => {
		const decode = Schema.decodeUnknownResult(CreateCollectionBody);
		expect(
			Result.isSuccess(decode({ name: "n".repeat(5000), description: "d".repeat(50_000) })),
		).toBe(true);
	});

	it("rejects unknown field properties on member fields", () => {
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(UpdateCollectionBody)({
					name: "n",
					description: null,
					collectionId: "collection",
					fields: [{ label: "A", type: "text", required: false, validation: { pattern: "x" } }],
				}),
			),
		).toBe(true);
	});
});
