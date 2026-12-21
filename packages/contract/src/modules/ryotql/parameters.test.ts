import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import type { PropertySchema } from "../../schema/property-schema";
import { bindArguments, bindPartialArguments, ParameterSchema } from "./parameters";

const text = { label: "Text", type: "string", description: "Search text" } as const;

describe("query parameter declarations and arguments", () => {
	it("applies defaults and conditional requirements while rejecting unknown and mistyped values", () => {
		const schema: PropertySchema = {
			rules: [
				{
					path: ["search"],
					kind: "validation",
					validation: { required: true },
					when: { value: true, operator: "eq", path: ["enabled"] },
				},
			],
			fields: {
				search: text,
				enabled: {
					type: "boolean",
					label: "Enabled",
					defaultValue: false,
					description: "Enable selection",
				},
				limit: {
					label: "Limit",
					type: "integer",
					defaultValue: 5,
					description: "Result limit",
					validation: { minimum: 1, maximum: 10 },
				},
			},
		};
		expect(Result.getOrThrow(bindArguments(schema, {}))).toEqual({ limit: 5, enabled: false });
		for (const input of [{ unknown: 1 }, { limit: 0 }, { limit: "5" }, { enabled: true }]) {
			expect(Result.isFailure(bindArguments(schema, input))).toBe(true);
		}
		expect(Result.getOrThrow(bindArguments(schema, { enabled: true, search: "sample" }))).toEqual({
			limit: 5,
			enabled: true,
			search: "sample",
		});
	});
	it("binds the arguments a selected choice implies over any supplied values", () => {
		const schema: PropertySchema = {
			fields: {
				days: { label: "Days", type: "integer", defaultValue: 0, description: "Window days" },
				window: {
					type: "enum",
					label: "Window",
					defaultValue: "week",
					description: "Reporting window",
					choices: {
						kind: "static",
						values: [
							{ value: "week", implies: { days: 7 } },
							{ value: "month", implies: { days: 30 } },
						],
					},
				},
			},
		};
		expect(Result.getOrThrow(bindArguments(schema, {}))).toEqual({ days: 7, window: "week" });
		expect(Result.getOrThrow(bindArguments(schema, { days: 365, window: "month" }))).toEqual({
			days: 30,
			window: "month",
		});
		expect(Result.getOrThrow(bindPartialArguments(schema, { window: "month" }))).toEqual({
			window: "month",
		});
		for (const implies of [{ missing: 1 }, { window: "month" }, { days: "seven" }]) {
			expect(
				Result.isFailure(
					Schema.decodeResult(ParameterSchema)({
						fields: {
							...schema.fields,
							window: {
								type: "enum",
								label: "Window",
								description: "Reporting window",
								choices: { kind: "static", values: [{ implies, value: "week" }] },
							},
						},
					}),
				),
			).toBe(true);
		}
	});
	it("rejects unsupported parameter types and invalid definitions at any array depth", () => {
		const invalid = [
			{ ...text, secret: true },
			{ ...text, format: { kind: "upload", allowedFileExtensions: ["csv"] } },
			{ ...text, format: { provider: "provider", kind: "oauth-connection" } },
			{ ...text, type: "object", properties: {} },
			{ ...text, type: "enum", choices: { kind: "dynamic", source: "choices" } },
			{ ...text, type: "array", items: { ...text, properties: {}, type: "object" } },
			{ ...text, type: "integer", defaultValue: -1, validation: { minimum: 0 } },
		];
		for (const property of invalid) {
			expect(
				Result.isFailure(Schema.decodeResult(ParameterSchema)({ fields: { value: property } })),
			).toBe(true);
		}
		expect(
			Result.isFailure(
				Schema.decodeResult(ParameterSchema)({
					fields: { value: text },
					rules: [
						{
							path: ["value"],
							kind: "validation",
							validation: { required: true },
							when: { value: "x", operator: "eq", path: ["missing"] },
						},
					],
				}),
			),
		).toBe(true);
	});
});
