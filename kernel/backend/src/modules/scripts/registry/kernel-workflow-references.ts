import type { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type {
	SandboxExecutionGrants,
	SandboxExecutionSubject,
} from "@ryot-io/contract/modules/scripts/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { Context, type Effect, type Scope } from "effect";
import type { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";

export class KernelWorkflowReferences extends Context.Service<
	KernelWorkflowReferences,
	{
		readonly resolveArtifactGrants: (
			input: unknown,
			subject: SandboxExecutionSubject,
			grants: undefined | SandboxExecutionGrants,
		) => Effect.Effect<undefined | SandboxExecutionGrants, SandboxRunError, Scope.Scope>;
		readonly execute: (
			workflowSlug: string,
			input: JsonValue,
			lane: ExecutionLane,
			executionId: string,
			parentExecutionId: string,
			callerAuthority: ScriptExecutionPrincipal,
			artifactOwnerExecutionId?: string,
		) => Effect.Effect<JsonValue, SandboxRunError, WorkflowEngine | WorkflowInstance>;
	}
>()(
	"@ryot-io/kernel-backend/modules/scripts/registry/kernel-workflow-references/KernelWorkflowReferences",
) {}
