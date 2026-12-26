import { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	type SandboxExecutionGrants,
	type SandboxExecutionSubject,
	sandboxSubjectUserId,
} from "@ryot-io/contract/modules/scripts/schemas";
import type { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { Context, Effect, Layer, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import type {
	ScriptInstallationInitialization,
	ScriptPluginRevision,
} from "#modules/scripts/authorization/principal";
import { DatabaseSession } from "#platform/db/session";

import { SandboxWorkflowReferenceRepository } from "../registry/workflow-references";
import { sandboxExecutionFailure } from "./result";
import {
	executeScriptExecutionWorkflow,
	type RetainPinnedExecution,
	SandboxWorkflowPinning,
	ScriptExecutionWorkflow,
} from "./workflow";

type ScriptExecutionInput = {
	input: unknown;
	lane: ExecutionLane;
	executionId: string;
	scriptId: SandboxScriptId;
	grants?: SandboxExecutionGrants;
	subject: SandboxExecutionSubject;
	pluginRevision?: ScriptPluginRevision;
	initialization?: ScriptInstallationInitialization;
};

const scriptExecutionPayload = Effect.fnUntraced(function* (input: ScriptExecutionInput) {
	const contextError = sandboxContextError(input.input);
	if (contextError) {
		return yield* new SandboxRunError({ message: contextError, kind: "invalid-input" });
	}
	const scriptInput = yield* Schema.decodeUnknownEffect(JsonValue)(input.input).pipe(
		Effect.mapError(
			() =>
				new SandboxRunError({
					kind: "invalid-input",
					message: "Sandbox script input must be JSON",
				}),
		),
	);
	return {
		lane: input.lane,
		input: scriptInput,
		subject: input.subject,
		scriptId: input.scriptId,
		executionId: input.executionId,
		resolutionMode: "exact" as const,
		resultMode: "execution" as const,
		...(input.grants ? { grants: input.grants } : {}),
		...(input.pluginRevision ? { pluginRevision: input.pluginRevision } : {}),
		...(input.initialization ? { initialization: input.initialization } : {}),
	};
});

export class ScriptExecutionService extends Context.Service<ScriptExecutionService>()(
	"@ryot-io/kernel-backend/modules/scripts/executions/service/ScriptExecutionService",
	{
		make: Effect.gen(function* () {
			const engine = yield* WorkflowEngine;
			const workflowReferences = yield* SandboxWorkflowReferenceRepository;
			const pinning = yield* SandboxWorkflowPinning;
			const database = yield* DatabaseSession;
			const executeWorkflow = Effect.fn("ScriptExecutionService.executeWorkflow")(
				function* (input: {
					input: JsonValue;
					lane: ExecutionLane;
					executionId: string;
					scriptId: SandboxScriptId;
					grants?: SandboxExecutionGrants;
					subject: SandboxExecutionSubject;
					pluginRevision?: ScriptPluginRevision;
				}) {
					const contextError = sandboxContextError(input.input);
					if (contextError) {
						return yield* new SandboxRunError({ message: contextError, kind: "invalid-input" });
					}
					return yield* dispatchAdmittedWorkflow(
						engine,
						ScriptExecutionWorkflow,
						sandboxSubjectUserId(input.subject),
						{
							executionId: input.executionId,
							payload: {
								lane: input.lane,
								input: input.input,
								subject: input.subject,
								resolutionMode: "exact",
								scriptId: input.scriptId,
								executionId: input.executionId,
								...(input.grants ? { grants: input.grants } : {}),
								...(input.pluginRevision ? { pluginRevision: input.pluginRevision } : {}),
							},
						},
					).pipe(
						Effect.catchTag("DbError", (error) =>
							Effect.fail(new SandboxRunError({ kind: "infrastructure", message: error.message })),
						),
					);
				},
			);

			const executeScript = Effect.fn("ScriptExecutionService.executeScript")(function* (
				input: ScriptExecutionInput,
			) {
				return yield* scriptExecutionPayload(input).pipe(
					Effect.flatMap((payload) =>
						executeScriptExecutionWorkflow(payload).pipe(
							Effect.provideService(WorkflowEngine, engine),
							Effect.provideService(DatabaseSession, database),
						),
					),
					Effect.catchTag("SandboxRunError", (error) =>
						Effect.succeed(sandboxExecutionFailure(error)),
					),
				);
			});

			const preRegisterPluginWorkflow = Effect.fn(
				"ScriptExecutionService.preRegisterPluginWorkflow",
			)(function* (input: {
				pluginId: string;
				executionId: string;
				accountUserId: UserId;
				executingUserId: UserId;
				scriptId: SandboxScriptId;
				retain?: RetainPinnedExecution;
			}) {
				const pin = yield* pinning.establish(
					{
						input: {},
						lane: "background",
						resolutionMode: "exact",
						scriptId: input.scriptId,
						executionId: input.executionId,
						subject: { type: "user", userId: input.executingUserId },
					},
					input.executionId,
					input.pluginId,
					input.retain,
				);
				if (!pin.principal.pluginRevision) {
					return yield* new SandboxRunError({
						kind: "missing-artifact",
						message: "Sandbox workflow plugin pin not found",
					});
				}
				return { ...pin, pluginRevision: pin.principal.pluginRevision };
			});

			const releaseWorkflowRegistration = (executionId: string) =>
				workflowReferences.release(executionId);

			return {
				executeScript,
				executeWorkflow,
				preRegisterPluginWorkflow,
				releaseWorkflowRegistration,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
