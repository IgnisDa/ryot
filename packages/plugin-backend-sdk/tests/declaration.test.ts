import { describe, expect, it } from "bun:test";

import { defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";
import { PluginPackageId } from "@ryot-io/plugin-kit/schema";

const publicOperation = {
	name: "Count",
	public: {
		auth: "user",
		title: "Count",
		demoAccess: "allowed",
		description: "Counts",
		hints: { idempotent: true, destructive: false },
	},
} as const;

const countContract = {
	operationSlug: "count",
	input: Schema.Struct({ limit: Schema.Int }),
	packageId: PluginPackageId.make("test/fixture"),
} as const;

const counted = defineOperation({
	...publicOperation,
	run: () => Effect.succeed({ output: "" }),
	contract: defineOperationContract({ ...countContract, output: Schema.String }),
});

const unrepresentable = defineOperation({
	...publicOperation,
	run: () => Effect.succeed({ output: 0n }),
	contract: defineOperationContract({ ...countContract, output: Schema.BigInt }),
});

describe("declarationFragment", () => {
	it("declares an authored manifest as JSON without its undefined properties", () => {
		expect(declarationFragment({ metadata: { icon: undefined, version: "1.0.0" } })).toEqual({
			kind: "manifest",
			manifest: { metadata: { version: "1.0.0" } },
		});
		expect(() => declarationFragment({ metadata: { icon: new Date(0) } })).toThrow(
			"The default export.metadata.icon is not JSON",
		);
	});

	it("declares a public operation's schemas as JSON Schema documents and a private one by identity", () => {
		expect(declarationFragment(counted)).toMatchObject({
			slug: "count",
			kind: "operation",
			output: { type: "string" },
			public: { title: "Count" },
			input: { type: "object", $schema: "https://json-schema.org/draft/2020-12/schema" },
		});
		expect(() => declarationFragment(unrepresentable)).toThrow(
			"Operation count has no JSON schema",
		);
		const internal = defineOperation({
			name: "Count",
			slug: "count",
			output: Schema.Void,
			input: Schema.Struct({}),
			run: () => Effect.succeed({ output: undefined }),
		});
		expect(declarationFragment(internal)).toEqual({
			slug: "count",
			name: "Count",
			kind: "operation",
		});
	});

	it("declares a query's parameters and each named query's row as a JSON Schema document", () => {
		const parameters = {
			fields: { kind: { type: "string", label: { key: "kind" }, description: "Item kind" } },
		} as const;
		const query = (row: Schema.Codec<unknown, unknown>) =>
			defineQuery({
				slug: "totals",
				name: "Totals",
				title: "Count items",
				description: "Counts items by kind",
				run: () => Effect.succeed({ totals: [] }),
				contract: defineQueryContract({ parameters, result: { totals: row } }),
			});
		expect(declarationFragment(query(Schema.Struct({ count: Schema.Int })))).toMatchObject({
			parameters,
			kind: "query",
			slug: "totals",
			name: "Totals",
			title: "Count items",
			description: "Counts items by kind",
			result: {
				totals: {
					type: "object",
					required: ["count"],
					$schema: "https://json-schema.org/draft/2020-12/schema",
				},
			},
		});
		expect(() => declarationFragment(query(Schema.BigInt))).toThrow(
			"Query totals has no JSON schema",
		);
	});

	it("declares an automation's trigger without its input projection", () => {
		const policy = defineAutomationPolicy({
			slug: "policy",
			name: "Policy",
			run: () => Effect.succeed({ items: [] }),
			trigger: {
				inputProjection: { entity: { properties: [] } },
				targets: [
					{
						resource: "entity",
						operation: "create",
						owner: { kind: "self" },
						entitySchemaSlug: "record",
					},
				],
			},
		});
		expect(declarationFragment(policy)).toEqual({
			name: "Policy",
			slug: "policy",
			kind: "automation",
			automationType: "policy",
			trigger: {
				targets: [
					{
						resource: "entity",
						operation: "create",
						owner: { kind: "self" },
						entitySchemaSlug: "record",
					},
				],
			},
		});
	});
});
