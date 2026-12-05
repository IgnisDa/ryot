import { ChangeSet } from "@ryot-app/contract/modules/changes/change-set";
import { SandboxBoundaryReason } from "@ryot-app/contract/modules/scripts/boundary-reason";
import { SANDBOX_FAILURE_KINDS } from "@ryot-app/contract/modules/scripts/wire";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { strictStruct } from "@ryot-app/contract/schema/utils";
import type { Effect as RuntimeEffect } from "@ryot-app/plugin-kit/effect";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { sandboxHostCapabilitySchema } from "../core/capabilities";
import { type SandboxHostError, sandboxHostErrorSchema } from "../wire";

const durableCallFields = {
	name: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
	index: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThanOrEqualTo(0)),
	),
};

export const workflowActivityRequestSchema = strictStruct({
	...durableCallFields,
	kind: Schema.Literal("activity"),
	args: strictStruct({
		input: JsonValue,
		scriptSlug: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
	}),
});
export const workflowChildRequestSchema = strictStruct({
	...durableCallFields,
	kind: Schema.Literal("child"),
	args: strictStruct({
		input: JsonValue,
		workflowSlug: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
	}),
});
export const workflowHostRequestSchema = strictStruct({
	...durableCallFields,
	kind: Schema.Literal("host"),
	args: strictStruct({ args: Schema.Array(JsonValue), capability: sandboxHostCapabilitySchema }),
});
export type WorkflowHostRequest = Schema.Schema.Type<typeof workflowHostRequestSchema>;
export const workflowNestedChildRequestSchema = strictStruct({
	...durableCallFields,
	kind: Schema.Literal("workflow-child"),
	args: strictStruct({
		input: JsonValue,
		workflowSlug: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
	}),
});
export const workflowDurableCallRequestSchema = Schema.Union([
	workflowActivityRequestSchema,
	workflowChildRequestSchema,
	workflowHostRequestSchema,
	workflowNestedChildRequestSchema,
]);
export type WorkflowDurableCallRequest = Schema.Schema.Type<
	typeof workflowDurableCallRequestSchema
>;

export const workflowReplayJournalEntrySchema = strictStruct({
	value: JsonValue,
	request: workflowDurableCallRequestSchema,
});
export type WorkflowReplayJournalEntry = Schema.Schema.Type<
	typeof workflowReplayJournalEntrySchema
>;

export const workflowReplayEnvelopeSchema = Schema.Union([
	strictStruct({
		checkpoint: JsonValue,
		state: Schema.Literal("checkpoint"),
		changes: Schema.optionalKey(ChangeSet),
		journalLength: durableCallFields.index,
		requests: Schema.Array(workflowDurableCallRequestSchema),
	}),
	strictStruct({
		state: Schema.Literal("pending"),
		journalLength: durableCallFields.index,
		requests: Schema.Array(workflowDurableCallRequestSchema),
	}),
	strictStruct({
		output: JsonValue,
		state: Schema.Literal("completed"),
		changes: Schema.optionalKey(ChangeSet),
		journalLength: durableCallFields.index,
		requests: Schema.Array(workflowDurableCallRequestSchema),
	}),
	strictStruct({
		error: Schema.String,
		state: Schema.Literal("failed"),
		journalLength: durableCallFields.index,
		data: Schema.optionalKey(SandboxBoundaryReason),
		kind: Schema.Literals([...SANDBOX_FAILURE_KINDS]),
		requests: Schema.Array(workflowDurableCallRequestSchema),
	}),
]);
export type WorkflowReplayEnvelope = Schema.Schema.Type<typeof workflowReplayEnvelopeSchema>;

export type WorkflowReplayHost = {
	readonly checkpoint?: JsonValue;
	readonly replayJournal: () => RuntimeEffect.Effect<WorkflowReplayJournal, SandboxHostError>;
};

export type WorkflowReplayJournal = {
	readonly length: number;
	readonly read: (
		index: number,
	) => RuntimeEffect.Effect<WorkflowReplayJournalEntry, SandboxHostError>;
};

export const workflowDurableResultSchema = Schema.Union([
	strictStruct({ value: JsonValue, state: Schema.Literal("success") }),
	strictStruct({ error: sandboxHostErrorSchema, state: Schema.Literal("failure") }),
]);
export type WorkflowDurableResult = Schema.Schema.Type<typeof workflowDurableResultSchema>;
