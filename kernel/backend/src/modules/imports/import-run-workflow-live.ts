import { Effect, Layer } from "effect";

import { implementWorkflow } from "#platform/workflow/scope";

import { IngestionCaptures } from "./capture-service";
import { ProcessImportRunWorkflow } from "./import-run-workflow";
import type { ImportRunJobData } from "./jobs";
import { IngestionExecutionLive } from "./layer";
import { ImportsRepository } from "./repository";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { toWorkflowError } from "./runtime/workflow-errors";
import { runSourceImportWorkflow } from "./source-import-workflow";

export const runProcessImportRunWorkflow = Effect.fn("ProcessImportRunWorkflow")(
	function* (payload: ImportRunJobData, executionId: string) {
		yield* Effect.annotateCurrentSpan({
			executionId,
			runId: payload.runId,
			userId: payload.userId,
		});
		yield* runSourceImportWorkflow(payload, executionId);
	},
	(effect, _payload, executionId) =>
		Effect.annotateLogs(effect, { executionId, workflow: "ProcessImportRunWorkflow" }).pipe(
			Effect.mapError(toWorkflowError),
		),
);

const ProcessImportRunWorkflowLive = implementWorkflow(
	ProcessImportRunWorkflow,
	runProcessImportRunWorkflow,
);

export const ImportWorkflowDefinitionsLive = ProcessImportRunWorkflowLive.pipe(
	Layer.provide(ImportSourceStateStore.layer),
	Layer.provide(
		Layer.mergeAll(IngestionExecutionLive, IngestionCaptures.layer, ImportsRepository.layer),
	),
);
