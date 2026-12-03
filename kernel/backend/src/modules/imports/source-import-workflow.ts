import { isTerminalImportRunStatus } from "@ryot-app/contract/modules/imports/schemas";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { genericImportWorkflowInputSchema } from "@ryot-app/plugin-backend-sdk/imports";
import { ExecutionFileStore } from "@ryot-app/sandbox/host/execution-files";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { DateTime, Effect, Schema } from "effect";

import { admitWorkflow } from "#modules/mutations/workflow-dispatch";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { makeActivity } from "#platform/workflow/scope";

import { reconcileGenericIngestionBatch } from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import { makeIngestionLifecycle } from "./ingestion-lifecycle";
import type { ImportRunJobData } from "./jobs";
import { ImportsRepository } from "./repository";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError, toWorkflowError } from "./runtime/workflow-errors";

export const runSourceImportWorkflow = Effect.fn("runSourceImportWorkflow")(function* (
	payload: ImportRunJobData,
	executionId: string,
) {
	const accountUserId = payload.command.accountUserId;
	if (!accountUserId) {
		return yield* new ImportRunError({ message: "Import account is missing" });
	}
	const scope = { runId: payload.runId, userId: payload.userId };
	yield* admitWorkflow(accountUserId).pipe(Effect.mapError(toWorkflowError));
	const sandbox = yield* ScriptExecutionService;
	const sourceStates = yield* ImportSourceStateStore;
	const repository = yield* ImportsRepository;
	const execution = yield* IngestionExecution;
	const captures = yield* IngestionCaptures;
	const artifacts = yield* ExecutionFileStore;
	const owner = `${executionId}-import`;
	const reference = `${executionId}-import-orchestrator`;
	const initial = yield* repository
		.getIngestionRunControl(scope)
		.pipe(Effect.mapError(toWorkflowError));
	if (!initial || isTerminalImportRunStatus(initial.status)) {
		yield* execution.cleanup(scope).pipe(Effect.mapError(toWorkflowError));
		return yield* Effect.void;
	}
	const kernelSource = initial.pins?.pluginRevisionId === null;
	const lifecycle = makeIngestionLifecycle({
		scope,
		failureMessage: "source ingestion failed",
		release: artifacts.release(owner, reference),
		reconcile: (batch) => reconcileGenericIngestionBatch(scope, batch),
		failureReason: kernelSource
			? { code: "input-transformation-failed" }
			: { operation: "plugin-import", code: "unexpected-failure" },
	});
	yield* lifecycle.settleOnInterrupt;
	const process = Effect.gen(function* () {
		const run = yield* repository.getIngestionRunControl(scope);
		if (yield* lifecycle.settleIfCancelling(run?.status)) {
			return yield* Effect.void;
		}
		if (!run?.plan || !run.pins) {
			return yield* new ImportRunError({ message: "Import execution plan is not pinned" });
		}
		yield* makeActivity({
			error: ImportRunError,
			name: "start-ingestion",
			success: Schema.Boolean,
			execute: repository
				.startIngestion({ scope, startedAt: yield* DateTime.nowAsDate })
				.pipe(Effect.mapError(toWorkflowError)),
		});
		const started = yield* repository.getIngestionRunControl(scope);
		if (started?.status !== "running") {
			yield* lifecycle.settleIfCancelling(started?.status);
			return yield* Effect.void;
		}
		yield* captures.recover(scope);
		const state = yield* sourceStates.materialize(scope);
		yield* artifacts.retain(owner, reference);
		const sourcePayloadHandle = yield* captures.stage({
			scope,
			outputIndex: 0,
			ownerExecutionId: owner,
			workflowExecutionId: owner,
			activityExecutionId: reference,
			bytes: new TextEncoder().encode(stableStringify(state.sourcePayload)),
		});
		const grants = yield* artifacts.materializeInputs(owner, reference, {
			namedArtifactPaths: state.namedArtifactPaths,
		});
		const input: JsonValue = yield* Schema.encodeUnknownEffect(genericImportWorkflowInputSchema)({
			plan: run.plan,
			sourcePayloadHandle,
			runId: payload.runId,
			source: state.source,
			command: payload.command,
		}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)));
		yield* sandbox.executeWorkflow({
			input,
			grants,
			lane: "background",
			executionId: owner,
			scriptId: state.workflowScriptId,
			...(state.pluginRevision ? { pluginRevision: state.pluginRevision } : {}),
			subject: { type: "user", userId: payload.userId, importRunId: payload.runId },
		});
		const current = yield* repository.getIngestionRunControl(scope);
		if (current?.status === "cancelling") {
			yield* lifecycle.finish("cancelled");
		} else if (
			!current?.collectionSealed ||
			(yield* repository.listBatches(scope)).some(({ data }) => data.state !== "applied")
		) {
			yield* lifecycle.finish("failed");
		} else {
			yield* lifecycle.finish("completed");
		}
		return yield* Effect.void;
	});
	yield* lifecycle.settleOnFailure(process).pipe(Effect.mapError(toWorkflowError));
	return yield* Effect.void;
});
