import { ExecutionLane } from "@ryot-app/contract/modules/automations/lifecycle";
import {
	SandboxExecutionGrants,
	SandboxExecutionSubject,
	SandboxScriptMetadata,
} from "@ryot-app/contract/modules/scripts/schemas";
import { SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { Schema } from "effect";

import {
	ScriptInstallationInitialization,
	ScriptPluginRevision,
} from "#modules/scripts/authorization/principal";

export const ScriptExecutionWorkflowPayload = Schema.Struct({
	input: JsonValue,
	lane: ExecutionLane,
	scriptId: SandboxScriptId,
	executionId: Schema.String,
	subject: SandboxExecutionSubject,
	startedAt: Schema.optional(Schema.String),
	grants: Schema.optional(SandboxExecutionGrants),
	/** Set when a workflow calls the script with `step.activity`: it returns `{ output, changes? }`. */
	activity: Schema.optional(Schema.Literal(true)),
	resolutionMode: Schema.Literals(["active", "exact"]),
	pluginRevision: Schema.optional(ScriptPluginRevision),
	resultMode: Schema.optional(Schema.Literal("execution")),
	initialization: Schema.optional(ScriptInstallationInitialization),
	/**
	 * Model-written code, compiled before the run starts, in place of a stored script. `caller` is the
	 * caller's description of how the code's capability calls run, which the `AgentCapabilityCalls` port reads.
	 */
	agent: Schema.optional(
		Schema.Struct({
			caller: JsonValue,
			source: Schema.String,
			scriptSlug: Schema.String,
			compiledCode: Schema.String,
			metadata: SandboxScriptMetadata,
		}),
	),
});

export type ScriptExecutionWorkflowPayload = Schema.Schema.Type<
	typeof ScriptExecutionWorkflowPayload
>;

export type PinnedScriptExecutionWorkflowPayload = ScriptExecutionWorkflowPayload & {
	readonly startedAt: string;
};
