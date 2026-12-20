import type { IngestionScope } from "@ryot-io/contract/modules/imports/ingestion";
import {
	ImportConflictError,
	ImportNotFoundError,
} from "@ryot-io/contract/modules/imports/schemas";
import { Context, Effect, Layer } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { interruptExecution } from "#platform/workflow/interruption";

import { ImportsRepository } from "./repository";
import { ingestionRootIdentity } from "./root-identity";

export class ImportRunCancellationService extends Context.Service<ImportRunCancellationService>()(
	"@ryot-io/kernel-backend/modules/imports/cancellation-service/ImportRunCancellationService",
	{
		make: Effect.gen(function* () {
			const engine = yield* WorkflowEngine;
			const repository = yield* ImportsRepository;

			const cancelRun = Effect.fn("ImportRunCancellationService.cancelRun")(function* (
				scope: IngestionScope,
			) {
				const { runId } = scope;
				const run = yield* repository.getRunControlForUser(scope);
				if (!run) {
					return yield* new ImportNotFoundError({ reason: { runId, code: "run-not-found" } });
				}
				if (run.status === "completed" || run.status === "failed" || run.status === "expired") {
					return yield* new ImportConflictError({
						reason: { runId, status: run.status, code: "run-not-cancellable" },
					});
				}
				if (run.status !== "cancelled") {
					yield* repository.cancelIngestion(scope).pipe(Effect.orDie);
					const current = yield* repository.getRunControlForUser(scope);
					if (current?.status === "cancelling") {
						yield* interruptExecution(ingestionRootIdentity(current)).pipe(
							Effect.provideService(WorkflowEngine, engine),
							Effect.orDie,
						);
					}
				}
				return { id: runId };
			});

			return { cancelRun };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
