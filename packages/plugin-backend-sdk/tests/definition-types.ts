import { defineAutomation, defineAutomationPolicy } from "@ryot-app/plugin-backend-sdk/automation";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { defineWorkflow } from "@ryot-app/plugin-backend-sdk/workflow";
import type { WorkflowReplayEnvelope } from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

import type { SandboxHostError } from "../src/wire.js";
import type { Equal, Expect } from "./type-assertions.js";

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
		targets: [{ resource: "entity", operation: "create", entitySchemaSlug: "item" }],
		inputProjection: {
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
	},
});
const policy = defineAutomationPolicy({
	slug: "typed-automation",
	name: "Typed automation",
	run: () => Effect.fail({ _tag: "PolicyFailure" as const }),
	trigger: {
		inputProjection: { entity: { properties: [] } },
		targets: [{ resource: "entity", operation: "create", entitySchemaSlug: "item" }],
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

const scriptInputType: Expect<Equal<Parameters<typeof script.run>[0], { readonly key: string }>> =
	true;
const scriptFailureType: Expect<
	Equal<
		Effect.Error<ReturnType<typeof script.run>>,
		SandboxHostError | { _tag: "InvalidCachedValue" }
	>
> = true;
const operationOutputType: Expect<
	Equal<Effect.Success<ReturnType<typeof operation.run>>, { output: string }>
> = true;
const operationFailureType: Expect<Equal<Effect.Error<ReturnType<typeof operation.run>>, never>> =
	true;
const failingOperationFailureType: Expect<
	Equal<Effect.Error<ReturnType<typeof failingOperation.run>>, { _tag: "InvalidOperationInput" }>
> = true;
const automationFailureType: Expect<
	Equal<Effect.Error<ReturnType<typeof automation.run>>, { _tag: "AutomationFailure" }>
> = true;
const policyFailureType: Expect<
	Equal<Effect.Error<ReturnType<typeof policy.run>>, { _tag: "PolicyFailure" }>
> = true;
const workflowOutputType: Expect<
	Equal<Effect.Success<ReturnType<typeof workflow.run>>, WorkflowReplayEnvelope>
> = true;
const workflowFailureType: Expect<
	Equal<Effect.Error<ReturnType<typeof workflow.run>>, SandboxHostError>
> = true;
void scriptInputType;
void scriptFailureType;
void operationOutputType;
void operationFailureType;
void failingOperationFailureType;
void automationFailureType;
void policyFailureType;
void workflowOutputType;
void workflowFailureType;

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
