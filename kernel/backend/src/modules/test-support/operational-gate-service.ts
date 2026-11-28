import type { LifecycleCommand } from "@ryot-app/contract/modules/automations/lifecycle";
import {
	TestSupportBadRequest,
	type TestSupportStartWorkflowLoadGateBody,
} from "@ryot-app/contract/modules/test-support/schemas";
import { AutomationExecutionId, type ImportRunId } from "@ryot-app/contract/schema/brands";
import { IsoUtcString } from "@ryot-app/contract/schema/utils";
import { SandboxSidecarSupervisor } from "@ryot-app/sandbox/host/supervisor";
import { sandboxContextError } from "@ryot-app/sandbox/protocol/limits";
import { inArray, or, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";

import { IngestionExecution } from "#modules/imports/execution-service";
import { ImportsRepository } from "#modules/imports/repository";
import { ImportsService } from "#modules/imports/service";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { sandboxJournalEntry } from "#schema/tables/sandbox-journal";

import { OperationalGateRepository } from "./operational-gate-repository";

const WORKFLOW_LOAD_GATE_CHUNK_SIZE = 1_000;

type PressureRow = {
	deadlocks: number;
	waiting_advisory_locks: number;
	lock_waiting_connections: number;
};

export class OperationalGateService extends Context.Service<OperationalGateService>()(
	"@ryot-app/kernel-backend/modules/test-support/operational-gate-service/OperationalGateService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const imports = yield* ImportsService;
			const repository = yield* ImportsRepository;
			const ingestion = yield* IngestionExecution;
			const gateRepository = yield* OperationalGateRepository;
			const sandbox = yield* ScriptExecutionService;
			const supervisor = yield* SandboxSidecarSupervisor;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const admission = yield* AccountAdmission.make;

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
						unit: "workflow executions",
					}),
				);

				const executionIds: string[] = [];
				for (const [chunkIndex, packedItems] of chunks.entries()) {
					const executionId = `${run.id}-workflow-load-${chunkIndex}`;
					executionIds.push(executionId);
					yield* sandbox
						.enqueuePluginWorkflow({
							executionId,
							accountUserId,
							lane: "background",
							pluginId: installation.id,
							input: { items: packedItems },
							workflowSlug: input.workflowSlug,
							executingUserId: input.executingUserId,
							pluginInstallationId: installation.installationId,
						})
						.pipe(
							Effect.catchTag(
								"SandboxRunError",
								(error) =>
									new TestSupportBadRequest({
										reason: { code: "invalid-request", diagnostic: error.message },
									}),
							),
						);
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
						sandbox
							.getPluginWorkflowResult(executionId)
							.pipe(Effect.map((result) => ({ executionId, ...result }))),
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
										unit: "workflow executions",
										completed: executions.length,
										exactTotal: executions.length,
										state: failed ? "failed" : "completed",
										lastAdvancedAt: advancedAt.toISOString(),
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

			const samplePressure = Effect.fn("OperationalGateService.samplePressure")(function* (
				executionIds: ReadonlyArray<string>,
			) {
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

				const journals = yield* session.run((db) =>
					db
						.select({
							entries: sql<number>`count(*)::int`,
							lastIndex: sql<number>`max(${sandboxJournalEntry.entryIndex})::int`,
						})
						.from(sandboxJournalEntry)
						.where(
							or(
								inArray(sandboxJournalEntry.executionId, [...executionIds]),
								...executionIds.map(
									(executionId) =>
										sql`starts_with(${sandboxJournalEntry.executionId}, ${`${executionId}-checkpoint-`})`,
								),
							),
						)
						.groupBy(sandboxJournalEntry.executionId),
				);
				const projectionErrors = journals.filter(
					({ entries, lastIndex }) => lastIndex !== entries - 1,
				).length;
				const maxJournalEntries = Math.max(
					0,
					...journals
						.filter(({ entries, lastIndex }) => lastIndex === entries - 1)
						.map(({ entries }) => entries),
				);

				return {
					sandbox: supervisor.snapshot(),
					locks: { waitingAdvisoryLocks: pressure.waiting_advisory_locks },
					journal: { projectionErrors, maxJournalEntries, projectionCount: journals.length },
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
