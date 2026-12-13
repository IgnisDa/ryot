import { describe, expect, it } from "bun:test";

import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Result } from "effect";

import { propertyFilterFields } from "./property-filter-fields";

const base = { description: "d" };

const schema: PropertySchema = {
	fields: {
		born: { ...base, type: "date", label: "Born" },
		name: { ...base, label: "Name", type: "string" },
		done: { ...base, label: "Done", type: "boolean" },
		ratio: { ...base, label: "Ratio", type: "number" },
		count: { ...base, label: "Count", type: "integer" },
		checked: { ...base, label: "Checked", type: "datetime" },
		nested: { ...base, type: "object", properties: {}, label: "Nested" },
		dynamic: { ...base, type: "enum", label: "Dynamic", choices: { source: "s", kind: "dynamic" } },
		tags: {
			...base,
			label: "Tags",
			type: "array",
			items: { ...base, label: "Tag", type: "string" },
		},
		colors: {
			...base,
			label: "Colors",
			type: "enum-array",
			choices: { kind: "static", values: [{ value: "red", label: "Red" }] },
		},
		level: {
			...base,
			type: "enum",
			label: "Level",
			choices: { kind: "static", values: [{ value: "easy", label: "Easy" }, { value: "hard" }] },
		},
	},
};

describe("propertyFilterFields", () => {
	it("maps property types to filter field types with labelled choices", () => {
		const fields = Result.getOrThrow(
			propertyFilterFields(schema, [
				{ property: "level", field: "levelField" },
				{ property: "colors", field: "colorsField" },
				{ property: "name", field: "nameField" },
				{ property: "count", field: "countField" },
				{ property: "ratio", field: "ratioField" },
				{ property: "born", field: "bornField" },
				{ property: "checked", field: "checkedField" },
				{ property: "done", field: "doneField" },
				{ property: "tags", field: "tagsField" },
			]),
		);
		expect(fields.map(({ key, type }) => [key, type])).toEqual([
			["level", "enum"],
			["colors", "enum-list"],
			["name", "text"],
			["count", "number"],
			["ratio", "number"],
			["born", "date"],
			["checked", "date"],
			["done", "boolean"],
			["tags", "text-list"],
		]);
		expect(fields[0]).toEqual({
			key: "level",
			type: "enum",
			kind: "value",
			label: "Level",
			field: "levelField",
			choices: [
				{ value: "easy", label: "Easy" },
				{ value: "hard", label: "hard" },
			],
		});
	});

	it("fails for unknown, dynamic-choice and unsupported properties", () => {
		for (const property of ["missing", "dynamic", "nested"]) {
			expect(Result.isFailure(propertyFilterFields(schema, [{ property, field: "f" }]))).toBe(true);
		}
	});
});
