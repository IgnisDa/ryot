import { describe, expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import {
	collectImmutableProperties,
	evaluatePropertySchemaRuleCondition,
	getAppPropertyDefinitionAtPath,
	getOrderedPropertySchemaFieldEntries,
	getPropertySchemaValueAtPath,
	isMissingPropertySchemaRequiredValue,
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

const numberField = (extra: Record<string, unknown>) => ({
	...extra,
	type: "number",
	label: "Progress",
	description: "Progress value",
});

describe("PropertySchema number normalization", () => {
	it.effect(
		"requires a round definition",
		() =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: { progress: numberField({ normalize: {} }) },
				}),
			),
		testTimeout,
	);
});

describe("PropertySchema presentation metadata", () => {
	it.effect(
		"accepts visibility rules",
		() =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(PropertySchema)({
						rules: [
							{
								path: ["secret"],
								kind: "visibility",
								visibility: { hidden: true },
								when: { value: true, operator: "neq", path: ["advanced"] },
							},
						],
						fields: {
							secret: { type: "string", label: "Secret", description: "An advanced secret" },
							advanced: { type: "boolean", label: "Advanced", description: "Show advanced fields" },
						},
					}),
				).toMatchObject({ rules: [{ kind: "visibility", visibility: { hidden: true } }] });
			}),
		testTimeout,
	);

	it.effect(
		"orders positioned fields stably and leaves position optional",
		() =>
			Effect.gen(function* () {
				const schema = yield* Schema.decodeEffect(PropertySchema)({
					fields: {
						last: { label: "Last", type: "string", description: "Last" },
						alsoLast: { type: "string", label: "Also last", description: "Also last" },
						first: { position: 1, type: "string", label: "First", description: "First" },
						second: { position: 2, type: "string", label: "Second", description: "Second" },
						secondTie: {
							position: 2,
							type: "string",
							label: "Second tie",
							description: "Second tie",
						},
					},
				});

				expect(getOrderedPropertySchemaFieldEntries(schema.fields).map(([key]) => key)).toEqual([
					"first",
					"second",
					"secondTie",
					"last",
					"alsoLast",
				]);
				expect(schema.fields.last?.position).toBeUndefined();
			}),
		testTimeout,
	);

	it.effect.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
		"rejects non-finite positions: %s",
		(position) =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: { value: { position, type: "string", label: "Value", description: "Value" } },
				}),
			),
		testTimeout,
	);

	it.effect.each([
		{ kind: "url" },
		{ kind: "email" },
		{ kind: "timezone" },
		{ kind: "upload", allowedFileExtensions: ["csv", "json"] },
		{ kind: "oauth-connection", provider: "example-service" },
	])(
		"accepts the $kind string format",
		(format) =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(PropertySchema)({
						fields: { value: { format, type: "string", label: "Value", description: "A value" } },
					}),
				).toMatchObject({ fields: { value: { format } } });
			}),
		testTimeout,
	);

	it.effect.each(["entity-id", "relationship-id"] as const)(
		"accepts explicit %s reference metadata",
		(kind) =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(PropertySchema)({
						fields: {
							value: {
								type: "string",
								label: "Reference",
								description: "Reference value",
								reference: { kind, required: true },
							},
						},
					}),
				).toMatchObject({ fields: { value: { reference: { kind, required: true } } } });
			}),
		testTimeout,
	);

	it.effect.each([{ kind: "entity" }, { required: false, kind: "entity-id" }])(
		"rejects invalid reference metadata %#",
		(reference) =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: {
						value: {
							reference,
							type: "string",
							label: "Reference",
							description: "Reference value",
						},
					},
				}),
			),
		testTimeout,
	);

	it.effect(
		"rejects reference metadata on non-string properties",
		() =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: { value: numberField({ reference: { kind: "entity-id" } }) },
				}),
			),
		testTimeout,
	);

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

	it.effect.each([
		{ allowedFileExtensions: [] },
		{ allowedFileExtensions: [""] },
		{ allowedFileExtensions: [" csv"] },
		{ allowedFileExtensions: ["CSV"] },
		{ allowedFileExtensions: [".csv"] },
		{ allowedFileExtensions: ["csv", "csv"] },
	])(
		"rejects invalid upload extensions %#",
		({ allowedFileExtensions }) =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: {
						file: {
							label: "File",
							type: "string",
							description: "A file",
							format: { kind: "upload", allowedFileExtensions },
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

	it("gets nested values and property definitions", () => {
		expect(
			getPropertySchemaValueAtPath({ settings: { secret: "value" } }, ["settings", "secret"]),
		).toBe("value");
		expect(
			getPropertySchemaValueAtPath({ settings: null }, ["settings", "secret"]),
		).toBeUndefined();
		expect(getAppPropertyDefinitionAtPath(schema.fields, ["settings", "secret"])).toMatchObject({
			type: "string",
			label: "Secret",
		});
		expect(getAppPropertyDefinitionAtPath(schema.fields, ["settings", "missing"])).toBeUndefined();
		expect(getAppPropertyDefinitionAtPath(schema.fields, ["enabled", "nested"])).toBeUndefined();
		expect(getAppPropertyDefinitionAtPath(schema.fields, [])).toBeUndefined();
	});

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

	it("resolves explicitly declared prototype-named properties", () => {
		const fields = { ["__proto__"]: schema.fields.settings };
		const values = { ["__proto__"]: { secret: "value" } };
		expect(getAppPropertyDefinitionAtPath(fields, ["__proto__", "secret"])).toBe(
			schema.fields.settings.properties.secret,
		);
		expect(getPropertySchemaValueAtPath(values, ["__proto__", "secret"])).toBe("value");
	});

	test.each([
		["all", { operator: "all", conditions: [{ path: ["present"], operator: "exists" }] }, true],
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
		["exists", { path: ["present"], operator: "exists" }, true],
		["not_exists", { path: ["undefined"], operator: "not_exists" }, true],
		["exists against null", { operator: "exists", path: ["explicitNull"] }, false],
		["not_exists against null", { operator: "not_exists", path: ["explicitNull"] }, true],
		["eq against null", { value: null, operator: "eq", path: ["explicitNull"] }, true],
		["neq against null", { value: null, operator: "neq", path: ["explicitNull"] }, false],
		["in against null", { operator: "in", value: [null, 1], path: ["explicitNull"] }, true],
		["eq", { operator: "eq", value: Number.NaN, path: ["notANumber"] }, true],
		["neq", { value: 0, operator: "neq", path: ["negativeZero"] }, true],
		["in", { operator: "in", path: ["notANumber"], value: [Number.NaN, 1] }, true],
		["not_in", { value: [0, 1], operator: "not_in", path: ["negativeZero"] }, true],
	] as const)("evaluates %s conditions", (_operator, condition, expected) => {
		expect(
			evaluatePropertySchemaRuleCondition(condition, {
				undefined,
				present: "value",
				status: "active",
				negativeZero: -0,
				explicitNull: null,
				notANumber: Number.NaN,
			}),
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

	it("hidden paths suppress declared and conditional requiredness", () => {
		const ruleSchema = {
			...schema,
			rules: [
				{
					kind: "visibility",
					visibility: { hidden: true },
					path: ["settings", "required"],
					when: { path: ["enabled"], operator: "exists" },
				},
				{
					kind: "visibility",
					path: ["settings", "secret"],
					visibility: { hidden: true },
					when: { path: ["enabled"], operator: "exists" },
				},
				{
					kind: "validation",
					path: ["settings", "secret"],
					validation: { required: true },
					when: { path: ["enabled"], operator: "exists" },
				},
			],
		} satisfies PropertySchema;
		const input = { enabled: true };

		expect(
			isPropertySchemaPathEffectivelyRequired(ruleSchema, ["settings", "required"], input),
		).toBe(false);
		expect(isPropertySchemaPathEffectivelyRequired(ruleSchema, ["settings", "secret"], input)).toBe(
			false,
		);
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

	test.each([
		[undefined, true],
		[null, true],
		["", false],
		[false, false],
		[0, false],
		[[], false],
	])("identifies missing required values", (value, expected) => {
		expect(isMissingPropertySchemaRequiredValue(value)).toBe(expected);
	});
});

describe("PropertySchema enum choices", () => {
	it.effect(
		"accepts labeled static, region and dynamic choices",
		() =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(PropertySchema)({
						fields: {
							region: enumField({ kind: "dynamic", source: "regions" }),
							status: enumField(
								{ kind: "static", values: [{ value: "active", label: "Active" }] },
								"active",
							),
							country: enumField({
								kind: "static",
								values: [
									{ value: "DE", kind: "region" },
									{ value: "419", kind: "region" },
								],
							}),
						},
					}),
				).toMatchObject({ fields: { status: { defaultValue: "active" } } });
			}),
		testTimeout,
	);

	it.effect.each([
		{ name: "empty choice values", field: enumField({ values: [], kind: "static" }) },
		{ name: "blank choice value", field: enumField({ kind: "static", values: [{ value: "  " }] }) },
		{
			name: "blank choice label",
			field: enumField({ kind: "static", values: [{ label: " ", value: "active" }] }),
		},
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
		{ name: "blank dynamic source", field: enumField({ source: " ", kind: "dynamic" }) },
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

	it.effect(
		"does not accept the removed options property",
		() =>
			Effect.flip(
				Schema.decodeEffect(PropertySchema)({
					fields: {
						status: {
							type: "enum",
							label: "Status",
							options: ["active"],
							description: "Status value",
						},
					},
				}),
			),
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
		"collects the immutable top-level properties",
		() =>
			Effect.gen(function* () {
				const schema = yield* Schema.decodeEffect(PropertySchema)({
					fields: { other: text, kind: { ...text, immutable: true } },
				});

				expect(collectImmutableProperties(schema)).toEqual(["kind"]);
			}),
		testTimeout,
	);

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
