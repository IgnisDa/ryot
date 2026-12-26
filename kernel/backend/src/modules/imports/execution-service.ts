import type {
	IngestionBatch,
	IngestionRun,
	IngestionScope,
	IngestionSummary,
} from "@ryot-io/contract/modules/imports/ingestion";
import { isTerminalImportRunStatus } from "@ryot-io/contract/modules/imports/schemas";
import type { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import type { PluginIngestionRetirementPolicy } from "#modules/plugins/packages/ingestion-retirement";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { DatabaseSession } from "#platform/db/session";
import { UsageObserver } from "#platform/usage";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { interruptWorkflowAndWait, isExecutionSettled } from "#platform/workflow/interruption";

import { IngestionCaptures } from "./capture-service";
import { ImportsRepository } from "./repository";
import { ingestionRootIdentity } from "./root-identity";
import { ImportRunError } from "./runtime/workflow-errors";
import { ImportWorkflowPinning } from "./workflow-pinning";

export type IngestionSettlementStatus = "failed" | "completed" | "cancelled";

const retirementPolicy = (
	run: Pick<IngestionRun, "failureReason">,
	requested?: PluginIngestionRetirementPolicy,
): PluginIngestionRetirementPolicy =>
	requested ??
	(run.failureReason?.code === "package-identity-conflict"
		? { kind: "quarantine", reason: { ...run.failureReason, code: "package-identity-conflict" } }
		: { kind: "removal" });

export class IngestionExecution extends Context.Service<IngestionExecution>()(
	"@ryot-io/kernel-backend/modules/imports/execution-service/IngestionExecution",
	{
		make: Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const captures = yield* IngestionCaptures;
			const pins = yield* ImportWorkflowPinning;
			const database = yield* DatabaseSession;
			const engine = yield* WorkflowEngine;
			const usage = yield* UsageObserver;
			const notifications = yield* WorkflowExecutionNotifications;
			// A plugin's chunks are written by its script, which only exists once a chunk has started.
			const chunkWriter = Effect.fnUntraced(function* (
				scope: IngestionScope,
				run: Pick<IngestionRun, "pins" | "pluginInstallationId">,
			) {
				return run.pins &&
					run.pluginInstallationId !== null &&
					(yield* repository.hasStartedBatch(scope))
					? run.pins.executionId
					: null;
			});
			const canCleanup = Effect.fn("IngestionExecution.canCleanup")(function* (
				scope: IngestionScope,
				run: Effect.Success<ReturnType<typeof repository.getIngestionRunControl>>,
			) {
				if (run?.failureReason?.code !== "package-identity-conflict") {
					return true;
				}
				const instance = yield* Effect.serviceOption(WorkflowInstance);
				const current = Option.getOrUndefined(instance);
				const writer = yield* chunkWriter(scope, run);
				const owners = [
					ingestionRootIdentity(run),
					...(writer ? [{ executionId: writer, workflowName: ScriptExecutionWorkflow._tag }] : []),
				];
				for (const owner of owners) {
					if (
						!(
							owner.executionId === current?.executionId &&
							owner.workflowName === current.workflow._tag
						) &&
						!(yield* isExecutionSettled(owner).pipe(Effect.provideService(WorkflowEngine, engine)))
					) {
						return false;
					}
				}
				return true;
			});
			const cleanup = Effect.fn("IngestionExecution.cleanup")(function* (scope: IngestionScope) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || !isTerminalImportRunStatus(run.status)) {
					return;
				}
				if (!(yield* canCleanup(scope, run))) {
					return;
				}
				yield* captures.cleanup(scope);
				if (run.pins?.pluginRevisionId) {
					yield* pins.release(run.pins.executionId);
				}
				yield* repository.releaseIngestionPins(scope);
			});
			/** Stops the run's writer and applies its batches; null when the run needs no settlement. */
			const prepareSettlement = Effect.fn("IngestionExecution.prepareSettlement")(function* <
				E,
				R,
			>(input: {
				scope: IngestionScope;
				status: IngestionSettlementStatus;
				retirementPolicy?: PluginIngestionRetirementPolicy;
				reconcile: (batch: IngestionBatch) => Effect.Effect<IngestionSummary, E, R>;
			}) {
				const run = yield* repository.getIngestionRunControl(input.scope);
				if (!run) {
					return null;
				}
				const policy = retirementPolicy(run, input.retirementPolicy);
				if (isTerminalImportRunStatus(run.status)) {
					if (policy.kind === "removal") {
						yield* cleanup(input.scope);
					}
					return null;
				}
				const requestedStatus =
					input.status === "completed" &&
					run.status !== "cancelling" &&
					!(yield* repository.isIngestionApplied(input.scope))
						? "failed"
						: input.status;
				if (run.status === "cancelling" || requestedStatus !== "completed") {
					yield* captures.stopWrites(input.scope);
					const writer = yield* chunkWriter(input.scope, run);
					if (writer) {
						yield* policy.kind === "quarantine"
							? engine.interrupt(ScriptExecutionWorkflow, writer)
							: interruptWorkflowAndWait(ScriptExecutionWorkflow, writer, {
									requireReply: true,
								}).pipe(
									Effect.provideService(WorkflowEngine, engine),
									Effect.provideService(WorkflowExecutionNotifications, notifications),
								);
					}
				}
				for (const { data } of yield* repository.listBatches(input.scope)) {
					if (data.state !== "applied") {
						yield* input.reconcile(data);
					}
				}
				return requestedStatus;
			});
			/** Records the status a prepared settlement requested, unless another transition won. */
			const finishSettlement = Effect.fn("IngestionExecution.finishSettlement")(function* (input: {
				scope: IngestionScope;
				status: IngestionSettlementStatus;
				failureReason?: ImportRunFailureReason;
				retirementPolicy?: PluginIngestionRetirementPolicy;
			}) {
				const run = yield* repository.getIngestionRunControl(input.scope);
				if (!run) {
					return false;
				}
				const policy = retirementPolicy(run, input.retirementPolicy);
				const finishedAt = yield* DateTime.nowAsDate;
				const settled = yield* database.transaction(
					Effect.gen(function* () {
						const status = yield* repository.finishActivities(input.scope, input.status);
						if (status === null) {
							return false;
						}
						return yield* repository.settleIngestion({
							status,
							finishedAt,
							scope: input.scope,
							...(status === "failed"
								? {
										failureReason: input.failureReason ?? {
											operation: "ingestion-completion",
											code: "unexpected-failure" as const,
										},
									}
								: {}),
							...(policy.kind === "quarantine" ? { failureReason: policy.reason } : {}),
						});
					}),
				);
				const cancelled =
					!settled &&
					(yield* repository.getIngestionRunControl(input.scope))?.status === "cancelling" &&
					(yield* database.transaction(
						repository.settleIngestion({
							scope: input.scope,
							status: "cancelled",
							finishedAt: yield* DateTime.nowAsDate,
							...(policy.kind === "quarantine" ? { failureReason: policy.reason } : {}),
						}),
					));
				if (settled || cancelled) {
					yield* usage.importEnded(input.scope);
				}
				if (policy.kind === "removal") {
					yield* cleanup(input.scope);
				}
				return settled;
			});
			const settle = Effect.fn("IngestionExecution.settle")(function* <E, R>(input: {
				scope: IngestionScope;
				status: IngestionSettlementStatus;
				failureReason?: ImportRunFailureReason;
				retirementPolicy?: PluginIngestionRetirementPolicy;
				reconcile: (batch: IngestionBatch) => Effect.Effect<IngestionSummary, E, R>;
			}) {
				const status = yield* prepareSettlement(input);
				return status === null ? false : yield* finishSettlement({ ...input, status });
			});
			const deleteReport = Effect.fn("IngestionExecution.deleteReport")(function* (
				scope: IngestionScope,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!(yield* canCleanup(scope, run))) {
					return yield* new ImportRunError({ message: "Ingestion execution is still settling" });
				}
				yield* cleanup(scope);
				return yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.assertPayloadsReleased(scope);
						return yield* repository.deleteIngestionReport(scope);
					}),
				);
			});
			const retire = Effect.fn("IngestionExecution.retire")(function* (input: {
				runId?: IngestionScope["runId"];
				userId: IngestionScope["userId"];
			}) {
				for (const { pins: retained } of yield* repository.listCleanupPins(input)) {
					if (retained?.pluginRevisionId) {
						yield* pins.release(retained.executionId);
					}
				}
				yield* captures.retire(input);
			});
			const abortAdmission = Effect.fn("IngestionExecution.abortAdmission")(function* (
				scope: IngestionScope,
			) {
				yield* repository.claimAdmissionAbort(scope);
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || run.plan || run.status !== "cancelling") {
					return false;
				}
				yield* pins.release(run.pins?.executionId ?? `${scope.runId}-import`);
				yield* captures.retire(scope);
				return yield* database.transaction(repository.abortAdmission(scope));
			});
			return {
				settle,
				retire,
				cleanup,
				deleteReport,
				abortAdmission,
				finishSettlement,
				prepareSettlement,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.mergeAll(ImportsRepository.layer, IngestionCaptures.layer)),
	);
}
