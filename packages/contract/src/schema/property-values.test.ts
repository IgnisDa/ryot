import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import { AppSchema } from "./property-schema";
import { parseAppSchemaPropertiesSafe, PROPERTY_DOCUMENT_MAX_BYTES } from "./property-values";

const noteSchema = {
	fields: {
		note: { label: "Note", type: "string", description: "Note", suggestions: ["Kept", "Lent"] },
	},
} as const;

const withSuggestions = (suggestions: readonly string[]) => ({
	fields: { note: { ...noteSchema.fields.note, suggestions } },
});

const parse = (length: number) =>
	parseAppSchemaPropertiesSafe({
		kind: "Entity",
		propertiesSchema: noteSchema,
		properties: { note: "x".repeat(length) },
	});

describe("string suggestions", () => {
	it("accept values outside the suggested ones", () => {
		expect(
			parseAppSchemaPropertiesSafe({ properties: { note: "Sold" }, propertiesSchema: noteSchema })
				.success,
		).toBe(true);
	});

	it("must be unique and non-blank in a schema", () => {
		const decode = Schema.decodeUnknownResult(AppSchema);
		expect(Result.isSuccess(decode(withSuggestions(["Kept"])))).toBe(true);
		expect(Result.isFailure(decode(withSuggestions(["Kept", "Kept"])))).toBe(true);
		expect(Result.isFailure(decode(withSuggestions([" "])))).toBe(true);
	});
});

describe("property document size", () => {
	it("rejects documents larger than the budget and accepts those within it", () => {
		const envelope = JSON.stringify({ note: "" }).length;
		expect(parse(PROPERTY_DOCUMENT_MAX_BYTES - envelope).success).toBe(true);
		expect(parse(PROPERTY_DOCUMENT_MAX_BYTES - envelope + 1)).toEqual({
			success: false,
			issues: [
				{
					path: [],
					message: `Entity properties exceed ${PROPERTY_DOCUMENT_MAX_BYTES} bytes as JSON`,
				},
			],
		});
	});
});
