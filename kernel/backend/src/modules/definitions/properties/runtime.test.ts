import { describe, expect, it } from "bun:test";

import { imagesField, videosField } from "@ryot-io/contract/schema/core";
import type {
	AppArrayProperty,
	AppBooleanProperty,
	AppDateProperty,
	AppEnumArrayProperty,
	AppEnumProperty,
	AppIntegerProperty,
	AppNumberProperty,
	AppObjectProperty,
	AppPropertyDefinition,
	AppStringProperty,
	PropertySchema,
	PropertySchemaRule,
	PropertySchemaRuleCondition,
} from "@ryot-io/contract/schema/property-schema";
import { validatePropertySchemaDefinition } from "@ryot-io/contract/schema/property-schema-definition";
import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";

const str = (overrides: Partial<AppStringProperty> = {}): AppPropertyDefinition => ({
	label: "F",
	type: "string",
	description: "F",
	...overrides,
});

const num = (overrides: Partial<AppNumberProperty> = {}): AppPropertyDefinition => ({
	label: "F",
	type: "number",
	description: "F",
	...overrides,
});

const int = (overrides: Partial<AppIntegerProperty> = {}): AppPropertyDefinition => ({
	label: "F",
	type: "integer",
	description: "F",
	...overrides,
});

const bool = (overrides: Partial<AppBooleanProperty> = {}): AppPropertyDefinition => ({
	label: "F",
	type: "boolean",
	description: "F",
	...overrides,
});

const date = (overrides: Partial<AppDateProperty> = {}): AppPropertyDefinition => ({
	label: "F",
	type: "date",
	description: "F",
	...overrides,
});

const enumProp = (
	values: string[],
	overrides: Partial<AppEnumProperty> = {},
): AppPropertyDefinition => ({
	label: "F",
	type: "enum",
	description: "F",
	choices: { kind: "static", values: values.map((value) => ({ value })) },
	...overrides,
});

const enumArrayProp = (
	values: string[],
	overrides: Partial<AppEnumArrayProperty> = {},
): AppPropertyDefinition => ({
	label: "F",
	description: "F",
	type: "enum-array",
	choices: { kind: "static", values: values.map((value) => ({ value })) },
	...overrides,
});

const arrayProp = (
	items: AppPropertyDefinition,
	overrides: Partial<AppArrayProperty> = {},
): AppPropertyDefinition => ({ items, label: "F", type: "array", description: "F", ...overrides });

const objectProp = (
	properties: Record<string, AppPropertyDefinition>,
	overrides: Partial<AppObjectProperty> = {},
): AppObjectProperty => ({
	label: "F",
	properties,
	type: "object",
	description: "F",
	...overrides,
});

const schema = (
	fields: Record<string, AppPropertyDefinition>,
	extra: Partial<PropertySchema> = {},
): PropertySchema => ({ fields, ...extra });

const parse = (fields: Record<string, AppPropertyDefinition>, properties: unknown) =>
	parsePropertyValuesSafe({ properties, propertiesSchema: schema(fields) });

const requiredRule = (
	targetPath: string[],
	condition: PropertySchemaRuleCondition,
): PropertySchemaRule => ({
	when: condition,
	path: targetPath,
	kind: "validation",
	validation: { required: true },
});

const visibilityRule = (
	targetPath: string[],
	condition: PropertySchemaRuleCondition,
): PropertySchemaRule => ({
	when: condition,
	path: targetPath,
	kind: "visibility",
	visibility: { hidden: true },
});

describe("parsePropertyValuesSafe - managed assets", () => {
	it("accepts the local, S3, and remote asset variants", () => {
		const result = parse(
			{ images: imagesField("Images"), videos: videosField("Videos") },
			{
				videos: [{ type: "local", key: "permanent/video.mp4" }],
				images: [
					{ type: "local", key: "permanent/image.jpg" },
					{ type: "s3", key: "permanent/image.jpg" },
					{ type: "remote", url: "https://example.com/image.jpg" },
				],
			},
		);

		expect(result).toMatchObject({ success: true });
	});

	it("requires the locator field for each asset variant", () => {
		const fields = { images: imagesField("Images") };
		expect(parse(fields, { images: [{ type: "local" }] }).success).toBe(false);
		expect(parse(fields, { images: [{ type: "remote" }] }).success).toBe(false);
		expect(
			parse(fields, {
				images: [{ key: "key", type: "remote", url: "https://example.com/image.jpg" }],
			}).success,
		).toBe(false);
	});
});

describe("parsePropertyValuesSafe - string property", () => {
	it("accepts null for an optional string", () => {
		const result = parse({ name: str() }, { name: null });
		expect(result).toMatchObject({ success: true, data: { name: null } });
	});

	it("validates timezone format as a named IANA zone", () => {
		const field = str({ format: { kind: "timezone" } });
		expect(parse({ value: field }, { value: "Asia/Kolkata" }).success).toBe(true);
		expect(parse({ value: field }, { value: "Not/AZone" }).success).toBe(false);
		expect(parse({ value: field }, { value: "+05:30" }).success).toBe(false);
	});
});

describe("parsePropertyValuesSafe - number property", () => {
	it("normalizes before maximum validation", () => {
		const field = num({ validation: { maximum: 100 }, normalize: { round: { scale: 2 } } });
		const result = parse({ n: field }, { n: 100.004 });
		expect(result).toMatchObject({ success: true, data: { n: 100 } });
	});
});

describe("parsePropertyValuesSafe - date property", () => {
	it("rejects invalid dates and dates that include a time", () => {
		expect(parse({ d: date() }, { d: "not-a-date" }).success).toBe(false);
		expect(parse({ d: date() }, { d: "2024-01-15T10:00:00Z" }).success).toBe(false);
	});
});

describe("parsePropertyValuesSafe - enum property", () => {
	it("matches enum values independently from display labels", () => {
		const result = parse(
			{
				status: enumProp(["internal"], {
					choices: { kind: "static", values: [{ value: "internal", label: "Internal" }] },
				}),
			},
			{ status: "internal" },
		);

		expect(result.success).toBe(true);
	});

	it("rejects unresolved dynamic choices before parsing values", () => {
		const result = parse(
			{ status: enumProp(["active"], { choices: { kind: "dynamic", source: "statuses" } }) },
			{ status: "active" },
		);

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.issues[0]).toEqual({
				path: ["status", "choices", "source"],
				message: "Dynamic choices for 'status' must be materialized before property parsing",
			});
		}
	});
});

describe("parsePropertyValuesSafe - enum-array property", () => {
	it("rejects items not in the choices list", () => {
		const result = parse({ tags: enumArrayProp(["a", "b"]) }, { tags: ["a", "z"] });
		expect(result.success).toBe(false);
	});
});

describe("parsePropertyValuesSafe - array property", () => {
	it("enforces required validation on array items", () => {
		const field = arrayProp(str({ validation: { required: true } }));
		expect(parse({ items: field }, { items: [null] }).success).toBe(false);
	});
});

describe("parsePropertyValuesSafe - rule conditions", () => {
	it("rejects a type-invalid hidden property with the visibility message", () => {
		const rule = visibilityRule(["secret"], { value: false, operator: "eq", path: ["enabled"] });
		const s = schema(
			{ secret: str(), enabled: bool() },
			{ rules: [{ ...rule, message: "secret is not accepted while disabled" }] },
		);
		const result = parsePropertyValuesSafe({
			propertiesSchema: s,
			properties: { secret: 42, enabled: false },
		});

		expect(result).toEqual({
			success: false,
			issues: [{ path: ["secret"], message: "secret is not accepted while disabled" }],
		});
	});

	it("lets visibility override both property and conditional requiredness", () => {
		const fields = { status: str(), secret: str({ validation: { required: true } }) };
		const s = schema(fields, {
			rules: [
				requiredRule(["secret"], { operator: "eq", value: "hidden", path: ["status"] }),
				visibilityRule(["secret"], { operator: "eq", value: "hidden", path: ["status"] }),
			],
		});

		expect(
			parsePropertyValuesSafe({ propertiesSchema: s, properties: { status: "hidden" } }).success,
		).toBe(true);
		expect(
			parsePropertyValuesSafe({ propertiesSchema: s, properties: { status: "visible" } }).success,
		).toBe(false);
	});

	it.each(
		[
			["__proto__", "toString"],
			["settings", "__proto__", "toString"],
		].map((path) => ({ path })),
	)("does not delete inherited properties while omitting hidden defaults %j", ({ path }) => {
		const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "toString");
		const s = schema(
			{ settings: objectProp({}), enabled: bool({ defaultValue: false }) },
			{ rules: [visibilityRule(path, { value: false, operator: "eq", path: ["enabled"] })] },
		);
		let result;
		let remainingDescriptor;
		try {
			result = parsePropertyValuesSafe({ propertiesSchema: s, properties: { settings: {} } });
			remainingDescriptor = Object.getOwnPropertyDescriptor(Object.prototype, "toString");
		} finally {
			if (descriptor) {
				Reflect.defineProperty(Object.prototype, "toString", descriptor);
			}
		}
		expect(result).toEqual({ success: true, data: { settings: {}, enabled: false } });
		expect(remainingDescriptor).toEqual(descriptor);
	});

	it("evaluates visibility from defaults and omits a hidden generated default", () => {
		const s = schema(
			{ status: str({ defaultValue: "hidden" }), secret: str({ defaultValue: "generated" }) },
			{
				rules: [visibilityRule(["secret"], { operator: "eq", value: "hidden", path: ["status"] })],
			},
		);

		expect(parsePropertyValuesSafe({ properties: {}, propertiesSchema: s })).toEqual({
			success: true,
			data: { status: "hidden" },
		});
	});

	it("eq: enforces required when condition matches", () => {
		const s = schema(
			{ status: str(), progress: num() },
			{ rules: [requiredRule(["progress"], { value: "done", operator: "eq", path: ["status"] })] },
		);

		const match = parsePropertyValuesSafe({ propertiesSchema: s, properties: { status: "done" } });
		expect(match.success).toBe(false);

		const noMatch = parsePropertyValuesSafe({
			propertiesSchema: s,
			properties: { status: "draft" },
		});
		expect(noMatch.success).toBe(true);
	});

	it("treats null as missing for a conditionally required property", () => {
		const s = schema(
			{ status: str(), progress: num() },
			{ rules: [requiredRule(["progress"], { value: "done", operator: "eq", path: ["status"] })] },
		);

		expect(
			parsePropertyValuesSafe({
				propertiesSchema: s,
				properties: { status: "done", progress: null },
			}).success,
		).toBe(false);
	});

	it("enforces a conditionally required nested property when its parent is absent", () => {
		const s = schema(
			{ status: str(), metadata: objectProp({ progress: num() }) },
			{
				rules: [
					requiredRule(["metadata", "progress"], {
						value: "done",
						operator: "eq",
						path: ["status"],
					}),
				],
			},
		);

		expect(
			parsePropertyValuesSafe({ propertiesSchema: s, properties: { status: "done" } }).success,
		).toBe(false);
	});

	it("prefers a conditional rule message over a declared required message", () => {
		const s = schema(
			{ status: str(), progress: num({ validation: { required: true } }) },
			{
				rules: [
					{
						kind: "validation",
						path: ["progress"],
						validation: { required: true },
						message: "progress is required when done",
						when: { value: "done", operator: "eq", path: ["status"] },
					},
				],
			},
		);

		const result = parsePropertyValuesSafe({ propertiesSchema: s, properties: { status: "done" } });

		expect(result).toEqual({
			success: false,
			issues: [{ path: ["progress"], message: "progress is required when done" }],
		});
	});
});

describe("validatePropertySchemaDefinition", () => {
	it("allows event references only as optional mutable top-level event properties", () => {
		const reference = { reference: { kind: "event-id" as const } };
		const allowed = { allowEventReferences: true };
		expect(validatePropertySchemaDefinition(schema({ about: str(reference) }), allowed)).toEqual(
			[],
		);
		expect(
			validatePropertySchemaDefinition(schema({ about: str(reference) })).map(
				({ message }) => message,
			),
		).toEqual(["Event references must be top-level event properties"]);
		expect(
			validatePropertySchemaDefinition(
				schema({ nested: objectProp({ about: str(reference) }) }),
				allowed,
			).map(({ path }) => path),
		).toEqual([["fields", "nested", "properties", "about", "reference"]]);
		expect(
			[
				{ reference: { required: true as const, kind: "event-id" as const } },
				{ ...reference, immutable: true as const },
				{ ...reference, validation: { required: true as const } },
			].flatMap((overrides) =>
				validatePropertySchemaDefinition(schema({ about: str(overrides) }), allowed).map(
					({ message }) => message,
				),
			),
		).toEqual(Array.from({ length: 3 }, () => "Event references must be optional and mutable"));
		expect(
			validatePropertySchemaDefinition(
				schema(
					{ status: str(), about: str(reference) },
					{
						rules: [
							{
								path: ["about"],
								kind: "validation",
								validation: { required: true },
								when: { value: "done", operator: "eq", path: ["status"] },
							},
						],
					},
				),
				allowed,
			).map(({ message }) => message),
		).toEqual(["Event references cannot be required by rules"]);
	});

	it("returns an issue when comparing a non-comparable property type", () => {
		const s = schema(
			{ progress: num(), meta: objectProp({ name: str() }) },
			{
				rules: [
					{
						kind: "validation",
						path: ["progress"],
						validation: { required: true },
						when: { value: "x", operator: "eq", path: ["meta"] },
					},
				],
			},
		);
		const issues = validatePropertySchemaDefinition(s);
		expect(issues.length).toBeGreaterThan(0);
		expect(issues.some((i) => i.message.includes("primitive"))).toBe(true);
	});

	it("returns an issue when a rule condition value type mismatches the property type", () => {
		const s = schema(
			{ count: int(), progress: num() },
			{
				rules: [
					{
						kind: "validation",
						path: ["progress"],
						validation: { required: true },
						when: { operator: "eq", path: ["count"], value: "not-a-number" },
					},
				],
			},
		);
		const issues = validatePropertySchemaDefinition(s);
		expect(issues.length).toBeGreaterThan(0);
	});

	it("validates visibility target and condition paths", () => {
		const missingTarget = schema(
			{ status: str() },
			{
				rules: [
					visibilityRule(["nonexistent"], { operator: "eq", value: "hidden", path: ["status"] }),
				],
			},
		);
		const missingCondition = schema(
			{ secret: str() },
			{
				rules: [
					visibilityRule(["secret"], { operator: "eq", value: "hidden", path: ["nonexistent"] }),
				],
			},
		);

		expect(validatePropertySchemaDefinition(missingTarget)[0]?.message).toContain("nonexistent");
		expect(validatePropertySchemaDefinition(missingCondition)[0]?.message).toContain("nonexistent");
	});

	it("rejects upload formats nested in objects even when allowed for imports", () => {
		const upload = str({ format: { kind: "upload", allowedFileExtensions: ["pdf"] } });
		const s = schema({ metadata: objectProp({ attachment: upload }) });

		expect(validatePropertySchemaDefinition(s, { allowUpload: true })).toEqual([
			{
				message: "The upload format must be top-level",
				path: ["fields", "metadata", "properties", "attachment", "format"],
			},
		]);
	});

	it("rejects upload formats nested in array items even when allowed for imports", () => {
		const upload = str({ format: { kind: "upload", allowedFileExtensions: ["pdf"] } });
		const s = schema({ attachments: arrayProp(upload) });

		expect(validatePropertySchemaDefinition(s, { allowUpload: true })).toEqual([
			{
				message: "The upload format must be top-level",
				path: ["fields", "attachments", "items", "format"],
			},
		]);
	});

	it("rejects upload formats outside import schemas", () => {
		const upload = str({ format: { kind: "upload", allowedFileExtensions: ["pdf"] } });

		expect(validatePropertySchemaDefinition(schema({ attachment: upload }))).toEqual([
			{
				path: ["fields", "attachment", "format"],
				message: "Upload properties are only allowed in import schemas",
			},
		]);
		expect(
			validatePropertySchemaDefinition(schema({ attachment: upload }), { allowUpload: true }),
		).toEqual([]);
	});

	it("rejects OAuth connection formats nested in objects", () => {
		const oauthConnection = str({ format: { provider: "account", kind: "oauth-connection" } });
		const s = schema({ metadata: objectProp({ account: oauthConnection }) });

		expect(validatePropertySchemaDefinition(s)).toEqual([
			{
				message: "The oauth-connection format must be top-level",
				path: ["fields", "metadata", "properties", "account", "format"],
			},
		]);
	});
});
