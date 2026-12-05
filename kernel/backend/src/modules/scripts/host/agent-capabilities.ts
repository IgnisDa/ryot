import type { SandboxRunError } from "@ryot-app/contract/errors";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import type { WorkflowDurableResult } from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { Context, type Effect } from "effect";
import type { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";

/**
 * Runs the capability calls of model-written code in the body of its script-execution workflow. The owner
 * of agent capabilities implements it; `caller` is what the code's caller put in the workflow's payload.
 */
export class AgentCapabilityCalls extends Context.Service<
	AgentCapabilityCalls,
	{
		readonly dispatch: (call: {
			readonly index: number;
			readonly caller: JsonValue;
			readonly executionId: string;
			readonly principal: ScriptExecutionPrincipal;
			readonly request: { readonly id: string; readonly input: JsonValue };
		}) => Effect.Effect<WorkflowDurableResult, SandboxRunError, WorkflowEngine | WorkflowInstance>;
	}
>()("@ryot-app/kernel-backend/modules/scripts/host/agent-capabilities/AgentCapabilityCalls") {}
