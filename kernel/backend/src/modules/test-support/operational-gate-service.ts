import type { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	TestSupportBadRequest,
	type TestSupportStartWorkflowLoadGateBody,
} from "@ryot-io/contract/modules/test-support/schemas";
import { AutomationExecutionId, type ImportRunId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { SandboxSidecarSupervisor } from "@ryot-io/sandbox/host/supervisor";
import { sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { IngestionExecution } from "#modules/imports/execution-service";
import { ImportsRepository } from "#modules/imports/repository";
import { ImportsService } from "#modules/imports/service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { DatabaseSession } from "#platform/db/session";

import { makeOperationalGateRepository } from "./operational-gate-repository";
import { workflowRunResult } from "./workflow-result";

const WORKFLOW_LOAD_GATE_CHUNK_SIZE = 1_000;

type PressureRow = {
	deadlocks: number;
	waiting_advisory_locks: number;
	lock_waiting_connections: number;
};

export class OperationalGateService extends Context.Service<OperationalGateService>()(
	"@ryot-io/kernel-backend/modules/test-support/operational-gate-service/OperationalGateService",
	{
		make: Effect.gen(function* () {
			const engine = yield* WorkflowEngine;
			const session = yield* DatabaseSession;
			const imports = yield* ImportsService;
			const repository = yield* ImportsRepository;
			const ingestion = yield* IngestionExecution;
			const gateRepository = yield* makeOperationalGateRepository;
			const sandbox = yield* ScriptExecutionService;
			const supervisor = yield* SandboxSidecarSupervisor;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const admission = yield* makeAccountAdmission;

			const startWorkflowLoad = Effect.fn("OperationalGateService.startWorkflowLoad")(function* (
				input: TestSupportStartWorkflowLoadGateBody,
			) {
				const accountUserId = yield* admission.currentAccount(input.executingUserId);
				const installation = yield* pluginRuntime.findPluginAvailableToUser(
					input.executingUserId,
					input.pluginId,
				);
				if (!installation) {
					return yield* new TestSupportBadRequest({
						reason: {
							code: "invalid-request",
							diagnostic: `Plugin ${input.pluginId} is not installed for this user`,
						},
					});
				}
				const scriptSlug = installation.manifest.workflows.find(
					({ slug }) => slug === input.workflowSlug,
				)?.scriptSlug;
				const script =
					scriptSlug &&
					(yield* pluginRuntime.findScriptInAvailablePlugin(installation, scriptSlug));
				if (!script) {
					return yield* new TestSupportBadRequest({
						reason: {
							code: "invalid-request",
							diagnostic: `Plugin ${input.pluginId} has no workflow ${input.workflowSlug}`,
						},
					});
				}
				const run = yield* imports.createManualRun({
					admissionKey: null,
					source: input.source,
					userId: input.executingUserId,
					pluginInstallationId: installation.installationId,
					inputSummary: { itemCount: input.itemCount, kind: "workflow-load-operational-gate" },
				});
				const startedAt = yield* DateTime.nowAsDate;
				const occurredAt = IsoUtcString.make(startedAt.toISOString());
				const rootExecutionId = AutomationExecutionId.make(`${run.id}-workflow-load`);
				const scope = { runId: run.id, accountUserId, userId: input.executingUserId };
				yield* session.transaction(
					Effect.gen(function* () {
						yield* repository.pinIngestion({
							scope,
							plan: { selection: {}, operation: "workflow-load-operational-gate" },
							pins: {
								pluginRevisionId: null,
								executionId: rootExecutionId,
								pluginConfigRevisionId: null,
								scriptId: "workflow-load-operational-gate",
							},
						});
						yield* repository.startIngestion({ scope, startedAt });
					}),
				);

				const items = Array.from({ length: input.itemCount }, (_, index) => ({
					index,
					providerId: input.providerId,
					entitySchemaSlug: input.entitySchemaSlug,
					externalId: `${input.identifierPrefix}-${index}`,
					command: {
						occurredAt,
						accountUserId,
						itemIdentity: JSON.stringify(["workflow-load", index]),
						causation: {
							depth: 0,
							rootExecutionId,
							source: "import",
							parentRunId: null,
							lane: "background",
							importRunId: run.id,
							parentTriggerId: null,
							executionId: rootExecutionId,
							initiator: { kind: "user", id: input.executingUserId },
						},
					} satisfies LifecycleCommand,
				}));
				const chunks: Array<typeof items> = [];
				let chunk: typeof items = [];
				for (const item of items) {
					const candidate = [...chunk, item];
					if (
						candidate.length > WORKFLOW_LOAD_GATE_CHUNK_SIZE ||
						sandboxContextError({ items: candidate })
					) {
						if (chunk.length === 0) {
							return yield* new TestSupportBadRequest({
								reason: {
									code: "invalid-request",
									diagnostic: "Workflow load gate item exceeds workflow limits",
								},
							});
						}
						chunks.push(chunk);
						chunk = [item];
					} else {
						chunk = candidate;
					}
				}
				if (chunk.length > 0) {
					chunks.push(chunk);
				}
				yield* session.transaction(
					repository.putActivity(scope, {
						wait: null,
						completed: 0,
						batchId: null,
						parentId: null,
						kind: "writing",
						state: "running",
						id: "workflow-load",
						exactTotal: chunks.length,
						lastAdvancedAt: occurredAt,
						unit: kernelMessage("definition.table-column.items"),
					}),
				);

				const executionIds: string[] = [];
				for (const [chunkIndex, packedItems] of chunks.entries()) {
					const executionId = `${run.id}-workflow-load-${chunkIndex}`;
					executionIds.push(executionId);
					const { pluginRevision } = yield* sandbox.preRegisterPluginWorkflow({
						executionId,
						accountUserId,
						scriptId: script.id,
						pluginId: installation.id,
						executingUserId: input.executingUserId,
					});
					yield* dispatchAdmittedWorkflow(engine, ScriptExecutionWorkflow, accountUserId, {
						executionId,
						discard: true,
						payload: {
							executionId,
							pluginRevision,
							lane: "background",
							scriptId: script.id,
							resolutionMode: "exact",
							input: { items: packedItems },
							subject: { type: "user", userId: input.executingUserId },
						},
					});
				}
				return { executionIds, runId: run.id };
			});

			const getWorkflowLoadResult = Effect.fn("OperationalGateService.getWorkflowLoadResult")(
				function* (input: {
					itemCount: number;
					runId: ImportRunId;
					executionIds: ReadonlyArray<string>;
				}) {
					const executions = yield* Effect.forEach(input.executionIds, (executionId) =>
						engine
							.poll(ScriptExecutionWorkflow, executionId)
							.pipe(
								Effect.map((result) => ({
									executionId,
									...workflowRunResult(result, (output) => ({ output })),
								})),
							),
					);
					const failures = executions.filter((execution) => execution.status === "failed");
					if (failures.length > 0) {
						yield* Effect.logError("Operational workflow load failed").pipe(
							Effect.annotateLogs({ failures, runId: input.runId }),
						);
					}
					if (executions.every(({ status }) => status === "completed" || status === "failed")) {
						const failed = executions.some(({ status }) => status === "failed");
						const scope = yield* gateRepository.runningScope(input.runId);
						if (scope) {
							const advancedAt = yield* DateTime.nowAsDate;
							yield* session.transaction(
								Effect.gen(function* () {
									yield* repository.putActivity(scope, {
										wait: null,
										batchId: null,
										parentId: null,
										kind: "writing",
										id: "workflow-load",
										completed: executions.length,
										exactTotal: executions.length,
										state: failed ? "failed" : "completed",
										lastAdvancedAt: advancedAt.toISOString(),
										unit: kernelMessage("definition.table-column.items"),
									});
									yield* repository.sealCollection(scope);
								}),
							);
							yield* ingestion.settle({
								scope,
								reconcile: () => Effect.succeed([]),
								status: failed ? "failed" : "completed",
								...(failed
									? {
											failureReason: {
												code: "unexpected-failure" as const,
												operation: "workflow-load-operational-gate",
											},
										}
									: {}),
							});
						}
					}
					return { executions, runId: input.runId };
				},
			);

			const samplePressure = Effect.gen(function* () {
				const [pressure] = yield* session.run((database) =>
					database.execute<PressureRow>(
						sql`
						SELECT
							(SELECT deadlocks::int FROM pg_stat_database WHERE datname = current_database()) AS deadlocks,
							(SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory' AND NOT granted) AS waiting_advisory_locks,
							(SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS lock_waiting_connections
					`,
						"objects",
					),
				);
				if (!pressure) {
					return yield* Effect.die(new Error("Operational pressure query returned no row"));
				}

				return {
					sandbox: supervisor.snapshot(),
					locks: { waitingAdvisoryLocks: pressure.waiting_advisory_locks },
					database: {
						deadlocks: pressure.deadlocks,
						lockWaitingConnections: pressure.lock_waiting_connections,
					},
				};
			});
			return { samplePressure, startWorkflowLoad, getWorkflowLoadResult };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
