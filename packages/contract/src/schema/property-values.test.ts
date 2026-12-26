import { describe, expect, it } from "bun:test";

import { parsePropertyValuesSafe, PROPERTY_DOCUMENT_MAX_BYTES } from "./property-values";

const noteSchema = {
	fields: {
		note: { label: "Note", type: "string", description: "Note", suggestions: ["Kept", "Lent"] },
	},
} as const;

const parse = (length: number) =>
	parsePropertyValuesSafe({
		kind: "Entity",
		propertiesSchema: noteSchema,
		properties: { note: "x".repeat(length) },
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
