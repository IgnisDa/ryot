import { describe, expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import {
	evaluatePropertySchemaRuleCondition,
	getAppPropertyDefinitionAtPath,
	getPropertySchemaValueAtPath,
	isPropertySchemaPathEffectivelyRequired,
	isPropertySchemaPathHidden,
	materializePropertySchemaChoices,
	PropertySchema,
} from "./property-schema";

const enumField = (choices: unknown, defaultValue?: unknown) => ({
	choices,
	type: "enum",
	label: "Status",
	...(defaultValue === undefined ? {} : { defaultValue }),
	description: "Status value",
});

const enumArrayField = (choices: unknown, defaultValue?: unknown) => ({
	choices,
	label: "Statuses",
	type: "enum-array",
	...(defaultValue === undefined ? {} : { defaultValue }),
	description: "Status values",
});

describe("PropertySchema presentation metadata", () => {
	it.effect.each([
		{ kind: "upload", allowedFileExtensions: ["json"] },
		{ kind: "oauth-connection", provider: "example-service" },
	])(
		"rejects defaults for the $kind string format",
		(format) =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: {
						file: {
							format,
							label: "File",
							type: "string",
							description: "A file",
							defaultValue: "export.json",
						},
					},
				}),
			),
		testTimeout,
	);
});

describe("PropertySchema rule semantics", () => {
	const schema = {
		fields: {
			enabled: { type: "boolean", label: "Enabled", description: "Enabled" },
			settings: {
				type: "object",
				label: "Settings",
				description: "Settings",
				properties: {
					secret: { type: "string", label: "Secret", description: "Secret" },
					required: {
						type: "string",
						label: "Required",
						description: "Required",
						validation: { required: true },
					},
				},
			},
		},
	} satisfies PropertySchema;

	test.each(
		[
			["__proto__", "toString"],
			["constructor"],
			["settings", "__proto__", "toString"],
			["enabled", "toString"],
		].map((path) => ({ path })),
	)("ignores inherited rule path segments %j", ({ path }) => {
		expect(getAppPropertyDefinitionAtPath(schema.fields, path)).toBeUndefined();
		expect(getPropertySchemaValueAtPath({ settings: {}, enabled: true }, path)).toBeUndefined();
	});

	test.each([
		[
			"any",
			{
				operator: "any",
				conditions: [
					{ operator: "eq", path: ["status"], value: "inactive" },
					{ path: ["missing"], operator: "not_exists" },
				],
			},
			true,
		],
		["exists against null", { operator: "exists", path: ["explicitNull"] }, false],
		["not_exists against null", { operator: "not_exists", path: ["explicitNull"] }, true],
		["eq against null", { value: null, operator: "eq", path: ["explicitNull"] }, true],
		["neq against null", { value: null, operator: "neq", path: ["explicitNull"] }, false],
		["in against null", { operator: "in", value: [null, 1], path: ["explicitNull"] }, true],
	] as const)("evaluates %s conditions", (_operator, condition, expected) => {
		expect(
			evaluatePropertySchemaRuleCondition(condition, { status: "active", explicitNull: null }),
		).toBe(expected);
	});

	it("hides a path when any exact visibility rule matches", () => {
		const ruleSchema = {
			...schema,
			rules: [
				{
					kind: "visibility",
					path: ["settings", "secret"],
					visibility: { hidden: true },
					when: { value: false, operator: "eq", path: ["enabled"] },
				},
				{
					kind: "visibility",
					path: ["settings", "secret"],
					visibility: { hidden: true },
					when: { value: true, operator: "eq", path: ["enabled"] },
				},
			],
		} satisfies PropertySchema;

		expect(isPropertySchemaPathHidden(ruleSchema, ["settings", "secret"], { enabled: true })).toBe(
			true,
		);
		expect(isPropertySchemaPathHidden(ruleSchema, ["settings"], { enabled: true })).toBe(false);
	});

	it("hides descendants when an ancestor visibility rule matches", () => {
		const ruleSchema = {
			...schema,
			rules: [
				{
					kind: "visibility",
					path: ["settings"],
					visibility: { hidden: true },
					when: { value: true, operator: "eq", path: ["enabled"] },
				},
			],
		} satisfies PropertySchema;
		const input = { enabled: true };

		expect(isPropertySchemaPathHidden(ruleSchema, ["settings", "required"], input)).toBe(true);
		expect(
			isPropertySchemaPathEffectivelyRequired(ruleSchema, ["settings", "required"], input),
		).toBe(false);
	});

	it("applies visible conditional requiredness without inspecting the target value", () => {
		const ruleSchema = {
			...schema,
			rules: [
				{
					kind: "validation",
					path: ["settings", "secret"],
					validation: { required: true },
					when: { value: true, operator: "eq", path: ["enabled"] },
				},
			],
		} satisfies PropertySchema;

		expect(
			isPropertySchemaPathEffectivelyRequired(ruleSchema, ["settings", "secret"], {
				enabled: true,
				settings: { secret: "already present" },
			}),
		).toBe(true);
		expect(
			isPropertySchemaPathEffectivelyRequired(ruleSchema, ["missing"], { enabled: true }),
		).toBe(false);
	});
});

describe("PropertySchema enum choices", () => {
	it.effect.each([
		{
			name: "labeled region choice",
			field: enumField({ kind: "static", values: [{ value: "DE", label: "DE", kind: "region" }] }),
		},
		{
			name: "region choice without a region code",
			field: enumField({ kind: "static", values: [{ value: "de", kind: "region" }] }),
		},
		{
			name: "duplicate choice values",
			field: enumField({ kind: "static", values: [{ value: "active" }, { value: "active" }] }),
		},
		{
			name: "static default outside choices",
			field: enumField({ kind: "static", values: [{ value: "active" }] }, "inactive"),
		},
		{
			name: "dynamic default",
			field: enumField({ kind: "dynamic", source: "statuses" }, "active"),
		},
		{
			name: "enum array default outside choices",
			field: enumArrayField({ kind: "static", values: [{ value: "active" }] }, ["inactive"]),
		},
		{
			name: "enum array dynamic default",
			field: enumArrayField({ kind: "dynamic", source: "statuses" }, ["active"]),
		},
	])(
		"rejects $name",
		({ field }) => Effect.flip(Schema.decodeEffect(PropertySchema)({ fields: { status: field } })),
		testTimeout,
	);

	it("materializes dynamic choices recursively and preserves static fields", () => {
		const staticField = {
			type: "enum",
			label: "Status",
			description: "Status value",
			choices: { kind: "static", values: [{ value: "active" }] },
		} satisfies PropertySchema["fields"][string];
		const schema = {
			fields: {
				static: staticField,
				status: {
					type: "enum",
					label: "Status",
					description: "Status value",
					choices: { kind: "dynamic", source: "statuses" },
				},
				metadata: {
					type: "object",
					label: "Metadata",
					description: "Metadata",
					properties: {
						region: {
							type: "enum",
							label: "Status",
							description: "Status value",
							choices: { kind: "dynamic", source: "regions" },
						},
					},
				},
			},
		} satisfies PropertySchema;

		const result = materializePropertySchemaChoices(schema, {
			regions: [{ value: "us", label: "United States" }],
			statuses: [{ value: "active" }, { value: "inactive" }],
		});

		expect(Result.isSuccess(result)).toBe(true);
		if (Result.isSuccess(result)) {
			expect(result.success.fields.static).toBe(staticField);
			expect(result.success.fields.status).toMatchObject({
				choices: { kind: "static", values: [{ value: "active" }, { value: "inactive" }] },
			});
			expect(result.success.fields.metadata).toMatchObject({
				properties: {
					region: {
						choices: { kind: "static", values: [{ value: "us", label: "United States" }] },
					},
				},
			});
		}
	});

	it.effect(
		"reports missing and invalid dynamic choice sources",
		() =>
			Effect.gen(function* () {
				const schema = yield* Schema.decodeEffect(PropertySchema)({
					fields: { status: enumField({ kind: "dynamic", source: "statuses" }) },
				});

				const missing = materializePropertySchemaChoices(schema, {});
				expect(Result.isFailure(missing)).toBe(true);
				if (Result.isFailure(missing)) {
					expect(missing.failure).toEqual([
						{
							source: "statuses",
							path: ["fields", "status", "choices", "source"],
							message: "Choice source 'statuses' for field 'status' was not provided",
						},
					]);
				}

				const invalid = materializePropertySchemaChoices(schema, {
					statuses: [{ value: "active" }, { value: "active" }],
				});
				expect(Result.isFailure(invalid)).toBe(true);
				if (Result.isFailure(invalid)) {
					expect(invalid.failure).toEqual([
						{
							source: "statuses",
							path: ["fields", "status", "choices", "values"],
							message:
								"Choice source 'statuses' for field 'status' contains invalid or duplicate choice values",
						},
					]);
				}
			}),
		testTimeout,
	);
});

describe("PropertySchema immutable properties", () => {
	const text = { label: "Name", type: "string", description: "A name" };

	it.effect(
		"rejects immutable on nested object properties and array items",
		() =>
			Effect.gen(function* () {
				const immutable = { ...text, immutable: true };

				yield* Effect.flip(
					Schema.decodeEffect(PropertySchema)({
						fields: {
							group: {
								type: "object",
								label: "Group",
								description: "A group",
								properties: { inner: immutable },
							},
						},
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PropertySchema)({
						fields: {
							list: { type: "array", label: "List", items: immutable, description: "A list" },
						},
					}),
				);
			}),
		testTimeout,
	);
});
