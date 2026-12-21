import { describe, expect } from "bun:test";

import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { parseLabeledPropertySchemaInput } from "./runtime";

describe("property schema DSL", () => {
	it.effect(
		"rejects rules that point at missing fields",
		() =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					parseLabeledPropertySchemaInput(
						{
							fields: {
								status: { type: "string", description: "Status", label: { key: "test.status" } },
							},
							rules: [
								{
									kind: "validation",
									path: ["progressPercent"],
									validation: { required: true },
									when: { operator: "eq", path: ["status"], value: "completed" },
								},
							],
						},
						"Event schema properties",
					),
				);

				expect(error.issues).toContainEqual({
					path: ["rules", "0", "path"],
					message: "Rule path 'progressPercent' does not exist",
				});
			}),
		testTimeout,
	);

	it.effect(
		"respects object unknown-key policies during payload validation",
		() =>
			Effect.gen(function* () {
				const schema = yield* parseLabeledPropertySchemaInput(
					{
						fields: {
							looseMeta: {
								type: "object",
								description: "Loose Meta",
								unknownKeys: "passthrough",
								label: { key: "test.loose-meta" },
								properties: {
									name: { type: "string", description: "Name", label: { key: "test.name" } },
								},
							},
							strictMeta: {
								type: "object",
								unknownKeys: "strict",
								description: "Strict Meta",
								label: { key: "test.strict-meta" },
								properties: {
									name: {
										type: "string",
										description: "Name",
										label: { key: "test.name" },
										validation: { required: true },
									},
								},
							},
						},
					},
					"Entity properties",
				);

				const strictResult = parsePropertyValuesSafe({
					propertiesSchema: schema,
					properties: { strictMeta: { name: "Ada", extra: true } },
				});
				expect(strictResult.success).toBe(false);
				if (!strictResult.success) {
					expect(strictResult.issues).toContainEqual({
						path: ["strictMeta", "extra"],
						message: "Expected no excess property",
					});
				}

				const passthroughResult = parsePropertyValuesSafe({
					propertiesSchema: schema,
					properties: { looseMeta: { name: "Ada", extra: true } },
				});
				expect(passthroughResult).toEqual({
					success: true,
					data: { looseMeta: { name: "Ada", extra: true } },
				});
			}),
		testTimeout,
	);
});
