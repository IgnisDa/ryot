import { ImportRunId, type IntegrationId, type UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import type { PluginIngestionRetirementPolicy } from "#modules/plugins/packages/ingestion-retirement";
import { DatabaseSession } from "#platform/db/session";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { interruptExecution, interruptExecutionAndWait } from "#platform/workflow/interruption";

import { reconcileGenericIngestionBatch } from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import { ImportsRepository } from "./repository";
import { ingestionRootIdentity } from "./root-identity";
import { ImportRunError } from "./runtime/workflow-errors";

export class IngestionRetirement extends Context.Service<IngestionRetirement>()(
	"@ryot-io/kernel-backend/modules/imports/retirement-service/IngestionRetirement",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* ImportsRepository;
			const execution = yield* IngestionExecution;
			const captures = yield* IngestionCaptures;
			const engine = yield* WorkflowEngine;
			const notifications = yield* WorkflowExecutionNotifications;
			const retire = Effect.fn("IngestionRetirement.retire")(function* (input: {
				userId: UserId;
				integrationId?: IntegrationId;
				pluginInstallationId?: string;
				policy: PluginIngestionRetirementPolicy;
			}) {
				if (
					input.policy.kind === "quarantine" &&
					input.pluginInstallationId !== input.policy.reason.installationId
				) {
					return yield* new ImportRunError({
						message: "Quarantine requires its exact installation",
					});
				}
				for (const run of yield* database.transaction(repository.retireRuns(input))) {
					if (input.policy.kind === "quarantine" && run.status !== "cancelling") {
						continue;
					}
					const scope = { userId: input.userId, runId: ImportRunId.make(run.id) };
					const root = ingestionRootIdentity(run);
					yield* (
						input.policy.kind === "quarantine"
							? interruptExecution(root)
							: interruptExecutionAndWait(root).pipe(
									Effect.provideService(WorkflowExecutionNotifications, notifications),
								)
					).pipe(Effect.provideService(WorkflowEngine, engine));
					yield* execution
						.settle({
							scope,
							status: "cancelled",
							retirementPolicy: input.policy,
							reconcile: (batch) => reconcileGenericIngestionBatch(scope, batch),
						})
						.pipe(
							Effect.provideService(DatabaseSession, database),
							Effect.provideService(ImportsRepository, repository),
							Effect.provideService(IngestionCaptures, captures),
						);
					if (input.policy.kind === "removal") {
						yield* execution.retire(scope);
					}
				}
				return yield* Effect.void;
			});
			return { retire };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
