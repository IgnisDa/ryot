import { describe, expect, it } from "bun:test";

import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { testKernelText as t } from "@ryot-io/kernel-messages/testing";
import { objectContaining } from "@ryot-io/testing/matchers";

import {
	describeSchemaFormFields,
	initialSchemaFormValues,
	type SchemaFormValues,
	toSchemaFormPayload,
	validateSchemaFormValues,
} from "./state";

const described = (label: string) => ({ label, description: label });

const choices = (...values: readonly string[]) => ({
	kind: "static" as const,
	values: values.map((value) => ({ value })),
});

const schema = {
	rules: [
		{
			path: ["note"],
			kind: "validation",
			validation: { required: true },
			message: "Note is required for the UK region",
			when: { value: "uk", operator: "eq", path: ["region"] },
		},
	],
	fields: {
		note: { ...described("Note"), type: "string" },
		year: { ...described("Year"), type: "integer", defaultValue: 2026 },
		payload: { ...described("Payload"), type: "object", properties: {} },
		archived: { ...described("Archived"), type: "boolean", defaultValue: false },
		title: { ...described("Title"), type: "string", validation: { required: true } },
		tags: { ...described("Tags"), type: "array", items: { ...described("Tag"), type: "string" } },
		records: {
			...described("Records"),
			type: "array",
			items: { ...described("Record"), type: "object", properties: {} },
		},
		region: {
			...described("Region"),
			type: "enum",
			defaultValue: "us",
			choices: { kind: "static", values: [{ value: "us" }, { value: "uk" }] },
		},
		categories: {
			...described("Categories"),
			type: "enum-array",
			choices: {
				kind: "static",
				values: [
					{ value: "work", label: "Work" },
					{ value: "personal", label: "Personal errands" },
				],
			},
		},
	},
} satisfies PropertySchema;

const cascadingVisibilitySchema = {
	fields: {
		note: { ...described("Note"), type: "string" },
		detail: { ...described("Detail"), type: "string" },
		dependent: { ...described("Dependent"), type: "string" },
		advanced: { ...described("Advanced"), type: "boolean", defaultValue: false },
	},
	rules: [
		{
			path: ["detail"],
			kind: "visibility",
			visibility: { hidden: true },
			when: { value: true, operator: "neq", path: ["advanced"] },
		},
		{
			kind: "visibility",
			path: ["dependent"],
			visibility: { hidden: true },
			when: { operator: "neq", path: ["detail"], value: "enabled" },
		},
		{
			path: ["note"],
			kind: "validation",
			validation: { required: true },
			when: { operator: "eq", path: ["detail"], value: "enabled" },
		},
	],
} satisfies PropertySchema;

const uploadSchema = {
	fields: {
		collection: { ...described("Collection"), type: "string" },
		username: { ...described("Username"), type: "string", validation: { required: true } },
		mode: {
			...described("Import method"),
			type: "enum",
			validation: { required: true },
			choices: choices("export", "user"),
		},
		exportUploadToken: {
			...described("Export file"),
			type: "string",
			validation: { required: true },
			format: { kind: "upload", allowedFileExtensions: ["zip"] },
		},
	},
	rules: [
		{
			kind: "visibility",
			path: ["exportUploadToken"],
			visibility: { hidden: true },
			when: { path: ["mode"], value: "export", operator: "neq" },
		},
		{
			path: ["username"],
			kind: "visibility",
			visibility: { hidden: true },
			when: { value: "user", path: ["mode"], operator: "neq" },
		},
		{
			kind: "validation",
			path: ["collection"],
			validation: { required: true },
			message: "An export needs a collection",
			when: { operator: "exists", path: ["exportUploadToken"] },
		},
	],
} satisfies PropertySchema;

describe("schema form state", () => {
	it("clears a hidden upload token from the payload and from rule conditions", () => {
		const values = {
			mode: "user",
			username: "ryot",
			collection: undefined,
			exportUploadToken: "token-1",
		};

		expect(
			describeSchemaFormFields(uploadSchema, t, values).fields.map((field) => field.key),
		).toEqual(["collection", "username", "mode"]);
		expect(validateSchemaFormValues(uploadSchema, values, t).has("collection")).toBe(false);
		expect(toSchemaFormPayload(uploadSchema, values)).toEqual({ mode: "user", username: "ryot" });
	});

	it("removes stale hidden values until cascading visibility stabilizes", () => {
		const values = { note: undefined, advanced: false, detail: "enabled", dependent: "retained" };

		expect(describeSchemaFormFields(cascadingVisibilitySchema, t, values).fields).toMatchObject([
			{ key: "note", required: false },
			{ key: "advanced" },
		]);
		expect(validateSchemaFormValues(cascadingVisibilitySchema, values, t).size).toBe(0);
		expect(toSchemaFormPayload(cascadingVisibilitySchema, values)).toEqual({ advanced: false });
	});

	it("takes an emptied text field for an unanswered one", () => {
		const errors = validateSchemaFormValues(
			schema,
			{ note: "", title: "", region: "us", categories: [] },
			t,
		);

		expect([...errors.keys()]).toEqual(["title"]);
		expect(
			validateSchemaFormValues(schema, { region: "us", title: undefined }, t).has("title"),
		).toBe(true);
	});

	it("uses blank defaults for exists conditions and conditional requiredness", () => {
		const defaultedSchema = {
			fields: {
				note: { ...described("Note"), type: "string" },
				text: { ...described("Text"), type: "string", defaultValue: "" },
				selections: {
					...described("Selections"),
					defaultValue: [],
					type: "enum-array",
					choices: { values: [], kind: "static" },
				},
			},
			rules: [
				{
					path: ["note"],
					kind: "validation",
					validation: { required: true },
					message: "Defaults make note required",
					when: {
						operator: "all",
						conditions: [
							{ path: ["text"], operator: "exists" },
							{ operator: "exists", path: ["selections"] },
						],
					},
				},
			],
		} satisfies PropertySchema;
		const values = { text: "", selections: [], note: undefined };

		expect(describeSchemaFormFields(defaultedSchema, t, values).fields).toContainEqual<unknown>(
			objectContaining({ key: "note", required: true }),
		);
		expect(validateSchemaFormValues(defaultedSchema, values, t).get("note")).toBe(
			"Note is required",
		);
		expect(toSchemaFormPayload(defaultedSchema, values)).toEqual({ text: "", selections: [] });
	});

	it("says what a number field takes", () => {
		const bounded = {
			fields: {
				pages: { ...described("Pages"), type: "integer" },
				score: { ...described("Score"), type: "number", validation: { minimum: 0, maximum: 10 } },
			},
		} satisfies PropertySchema;
		const message = (values: SchemaFormValues) => [
			...validateSchemaFormValues(bounded, values, t).values(),
		];

		expect(message({ pages: "abc" })).toEqual(["Enter a whole number."]);
		expect(message({ score: 11 })).toEqual(["Enter a number from 0 to 10."]);
	});

	it("lets explicit null override a default", () => {
		const defaultedSchema = {
			rules: [
				{
					path: ["note"],
					kind: "validation",
					validation: { required: true },
					when: { value: "us", operator: "eq", path: ["region"] },
				},
			],
			fields: {
				note: { ...described("Note"), type: "string" },
				region: {
					...described("Region"),
					type: "enum",
					defaultValue: "us",
					choices: { kind: "static", values: [{ value: "us" }, { value: "uk" }] },
				},
			},
		} satisfies PropertySchema;

		expect(validateSchemaFormValues(defaultedSchema, { region: "uk" }, t).has("note")).toBe(false);
		expect(validateSchemaFormValues(defaultedSchema, { region: null }, t).has("note")).toBe(false);
		expect(toSchemaFormPayload(defaultedSchema, { region: null })).toEqual({ region: null });
	});

	it("leaves emptied text out of the payload and keeps materialized defaults", () => {
		expect(
			toSchemaFormPayload(schema, {
				note: "",
				year: 2026,
				archived: false,
				title: "Sample",
				region: undefined,
				categories: ["work"],
			}),
		).toEqual({ year: 2026, region: "us", archived: false, title: "Sample", categories: ["work"] });
		expect(toSchemaFormPayload(schema, { note: "", region: undefined })).toEqual({
			year: 2026,
			region: "us",
			archived: false,
		});
	});

	it("keeps a defaulted single-choice enum in the payload without rendering it", () => {
		const fixed = {
			fields: {
				baseUrl: { ...described("Base URL"), type: "string" },
				kind: {
					...described("Kind"),
					type: "enum",
					validation: { required: true },
					defaultValue: "example-service",
					choices: choices("example-service"),
				},
			},
		} satisfies PropertySchema;

		expect(describeSchemaFormFields(fixed, t).fields).toEqual<unknown>([
			objectContaining({ key: "baseUrl" }),
		]);
		expect(initialSchemaFormValues(fixed)).toEqual({ baseUrl: undefined, kind: "example-service" });
		expect(toSchemaFormPayload(fixed, { baseUrl: "https://service.test" })).toEqual({
			kind: "example-service",
			baseUrl: "https://service.test",
		});
		expect(toSchemaFormPayload(fixed, { kind: "wrong", baseUrl: "https://service.test" })).toEqual({
			kind: "example-service",
			baseUrl: "https://service.test",
		});
	});

	it("keeps an emptied list in the payload so it can be cleared", () => {
		const listSchema = {
			fields: {
				sites: {
					...described("Sites"),
					type: "array",
					defaultValue: ["kept.example"],
					items: { ...described("Site"), type: "string" },
				},
			},
		} satisfies PropertySchema;

		expect(toSchemaFormPayload(listSchema, { sites: [] })).toEqual({ sites: [] });
		expect(toSchemaFormPayload(listSchema, { sites: ["a.example"] })).toEqual({
			sites: ["a.example"],
		});
	});
});

describe("timezone format", () => {
	const timezoneSchema = {
		fields: {
			timezone: {
				...described("Timezone"),
				type: "string",
				format: { kind: "timezone" },
				validation: { required: true },
			},
		},
	} satisfies PropertySchema;

	it("defaults to the browser zone unless the schema declares a default", () => {
		expect(initialSchemaFormValues(timezoneSchema, "Europe/Paris")).toEqual({
			timezone: "Europe/Paris",
		});
		const declared = {
			fields: { timezone: { ...timezoneSchema.fields.timezone, defaultValue: "UTC" } },
		} satisfies PropertySchema;
		expect(initialSchemaFormValues(declared, "Europe/Paris")).toEqual({ timezone: "UTC" });
	});
});
