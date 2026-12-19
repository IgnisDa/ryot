import { defineAutomation, defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";
import type { WorkflowReplayEnvelope } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";

import type { PolicyHost } from "../src/core.js";
import type { SandboxHostError } from "../src/wire.js";
import type { Equal } from "./type-assertions.js";

const script = defineOperation({
	slug: "typed-script",
	name: "Typed script",
	output: Schema.NullOr(Schema.Finite),
	input: Schema.Struct({ key: Schema.String }),
	run: (input, host) =>
		host.getCachedValue(input.key).pipe(
			Effect.filterOrFail(
				(value): value is number => typeof value === "number",
				() => ({ _tag: "InvalidCachedValue" as const }),
			),
			Effect.map((output) => ({ output })),
		),
});

const operation = defineOperation({
	output: Schema.String,
	slug: "typed-operation",
	name: "Typed operation",
	input: Schema.Struct({ value: Schema.Finite }),
	run: (input) => Effect.succeed({ output: String(input.value) }),
});
const failingOperation = defineOperation({
	output: Schema.String,
	slug: "typed-operation",
	name: "Typed operation",
	input: Schema.Struct({ value: Schema.Finite }),
	run: (input) =>
		input.value < 0
			? Effect.fail({ _tag: "InvalidOperationInput" as const })
			: Effect.succeed({ output: String(input.value) }),
});

const automation = defineAutomation({
	slug: "typed-automation",
	name: "Typed automation",
	run: () => Effect.fail({ _tag: "AutomationFailure" as const }),
	trigger: {
		inputProjection: {
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
		targets: [
			{
				resource: "entity",
				operation: "create",
				owner: { kind: "self" },
				entitySchemaSlug: "item",
			},
		],
	},
});
const policy = defineAutomationPolicy({
	slug: "typed-automation",
	name: "Typed automation",
	run: () => Effect.fail({ _tag: "PolicyFailure" as const }),
	trigger: {
		inputProjection: { entity: { properties: [] } },
		targets: [
			{
				resource: "entity",
				operation: "create",
				owner: { kind: "self" },
				entitySchemaSlug: "item",
			},
		],
	},
});

const workflowIdentity = { slug: "typed-workflow", name: "Typed workflow" };
const workflow = defineWorkflow({
	...workflowIdentity,
	output: Schema.String,
	input: Schema.Struct({ value: Schema.Finite }),
	run: (input, replay) =>
		replay
			.activity(
				"format",
				{
					output: Schema.String,
					referenceKind: "operation",
					operationSlug: "format-value",
					input: Schema.Struct({ value: Schema.Finite }),
				},
				input,
			)
			.pipe(Effect.map((output) => ({ output }))),
});

const totalsContract = defineQueryContract({
	result: { totals: Schema.Struct({ count: Schema.Finite }) },
	parameters: {
		fields: {
			kind: {
				type: "string",
				defaultValue: "book",
				label: { key: "kind" },
				description: "Item kind",
			},
		},
	},
});
const query = defineQuery({
	slug: "typed-query",
	name: "Typed query",
	title: "Count items",
	contract: totalsContract,
	description: "Counts items by kind",
	run: (input, host) => {
		true satisfies Equal<typeof host, PolicyHost>;
		return input.kind === ""
			? Effect.fail({ _tag: "QueryFailure" as const })
			: Effect.succeed({ totals: [{ count: 1 }] });
	},
});

defineQuery({
	slug: "typed-query",
	name: "Typed query",
	title: "Count items",
	contract: totalsContract,
	description: "Counts items by kind",
	// @ts-expect-error a query returns the rows of every named query its contract declares.
	run: () => Effect.succeed({ others: [] }),
});

true satisfies Equal<Parameters<typeof query.run>[0], { readonly kind: null | string }>;
true satisfies Equal<Effect.Error<ReturnType<typeof query.run>>, { _tag: "QueryFailure" }>;
true satisfies Equal<Parameters<typeof script.run>[0], { readonly key: string }>;
true satisfies Equal<
	Effect.Error<ReturnType<typeof script.run>>,
	SandboxHostError | { _tag: "InvalidCachedValue" }
>;
true satisfies Equal<Effect.Success<ReturnType<typeof operation.run>>, { output: string }>;
true satisfies Equal<Effect.Error<ReturnType<typeof operation.run>>, never>;
true satisfies Equal<
	Effect.Error<ReturnType<typeof failingOperation.run>>,
	{ _tag: "InvalidOperationInput" }
>;
true satisfies Equal<
	Effect.Error<ReturnType<typeof automation.run>>,
	{ _tag: "AutomationFailure" }
>;
true satisfies Equal<Effect.Error<ReturnType<typeof policy.run>>, { _tag: "PolicyFailure" }>;
true satisfies Equal<Effect.Success<ReturnType<typeof workflow.run>>, WorkflowReplayEnvelope>;
true satisfies Equal<Effect.Error<ReturnType<typeof workflow.run>>, SandboxHostError>;

defineWorkflow({
	...workflowIdentity,
	output: Schema.String,
	input: Schema.Struct({}),
	run: (_input, replay) =>
		replay
			.activity(
				"invalid",
				{
					output: Schema.String,
					referenceKind: "operation",
					operationSlug: "typed-activity",
					input: Schema.Struct({ value: Schema.Finite }),
				},
				// @ts-expect-error activity inputs are inferred from the direct operation reference.
				{ value: "wrong" },
			)
			.pipe(Effect.map((output) => ({ output }))),
});
