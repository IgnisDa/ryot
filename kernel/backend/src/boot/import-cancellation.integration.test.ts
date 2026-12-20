import { expect } from "bun:test";

import {
	AutomationExecutionId,
	ImportRunId,
	IntegrationId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Layer, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { ImportRunCancellationService } from "#modules/imports/cancellation-service";
import { ProcessImportRunWorkflow } from "#modules/imports/import-run-workflow";
import { ImportsRepository } from "#modules/imports/repository";
import { ProcessIntegrationRunWorkflow } from "#modules/integrations/integration-workflow";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers } from "#platform/jobs/worker";
import { PostgresWorkflowEngine } from "#platform/workflow/engine";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { implementWorkflow, makeActivity } from "#platform/workflow/scope";
import { importRun, integration, user } from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

const inactiveEngine = PostgresWorkflowEngine.pipe(
	Layer.provideMerge(
		Layer.mergeAll(JobQueue.layer, JobHandlers.layer, WorkflowExecutionNotifications.layer),
	),
);

const firstActivity = () =>
	makeActivity({
		error: Schema.Never,
		success: Schema.Void,
		name: "first-activity",
		execute: Effect.die("Cancelled workflow reached its first activity"),
	});

const roots = Layer.mergeAll(
	implementWorkflow(ProcessImportRunWorkflow, firstActivity),
	implementWorkflow(ProcessIntegrationRunWorkflow, firstActivity),
).pipe(Layer.provideMerge(inactiveEngine));

layer(isolatedDatabaseLayer("import_cancellation"))((test) => {
	test.effect(
		"cancels both persisted roots after restart before their first activation",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const userId = UserId.make("owner");
				const integrationId = IntegrationId.make("delivery");
				const manualId = ImportRunId.make("manual");
				const deliveryId = ImportRunId.make("delivery-run");
				yield* database.run((db) =>
					db.insert(user).values({ id: userId, name: "Owner", email: "owner@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(integration)
						.values({
							userId,
							lot: "sink",
							id: integrationId,
							provider: "data-json",
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "delivery-token",
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				yield* database.run((db) =>
					db.insert(importRun).values([
						{ userId, id: manualId, source: "data-json" },
						{ userId, integrationId, id: deliveryId, source: "data-json", integrationLot: "sink" },
					]),
				);
				yield* Effect.gen(function* () {
					const engine = Context.get(yield* Layer.build(roots), WorkflowEngine);
					yield* dispatchAdmittedWorkflow(engine, ProcessImportRunWorkflow, userId, {
						discard: true,
						executionId: manualId,
						payload: {
							userId,
							runId: manualId,
							command: rootLifecycleCommand({
								source: "import",
								lane: "background",
								accountUserId: userId,
								importRunId: manualId,
								itemIdentity: manualId,
								initiator: { id: userId, kind: "user" },
								executionId: AutomationExecutionId.make(manualId),
								occurredAt: IsoUtcString.make("2026-01-01T00:00:00.000Z"),
							}),
						},
					});
					yield* dispatchAdmittedWorkflow(engine, ProcessIntegrationRunWorkflow, userId, {
						discard: true,
						executionId: deliveryId,
						payload: { userId, integrationId, runId: deliveryId, accountUserId: userId },
					});
				}).pipe(Effect.scoped);

				yield* Effect.gen(function* () {
					const services = yield* Layer.build(
						ImportRunCancellationService.layer.pipe(
							Layer.provideMerge(Layer.mergeAll(ImportsRepository.layer, inactiveEngine)),
						),
					);
					const service = Context.get(services, ImportRunCancellationService);
					const repository = Context.get(services, ImportsRepository);
					for (const runId of [manualId, deliveryId]) {
						const scope = { runId, userId };
						yield* service.cancelRun(scope);
						expect((yield* repository.getRunControlForUser(scope))?.status).toBe("cancelling");
					}
				}).pipe(Effect.scoped);
				yield* Effect.gen(function* () {
					const services = yield* Layer.build(roots);
					yield* Effect.gen(function* () {
						const activate = (yield* JobHandlers).get("workflow-activation");
						assert(activate);
						for (const [workflow, executionId] of [
							[ProcessImportRunWorkflow, manualId],
							[ProcessIntegrationRunWorkflow, deliveryId],
						] as const) {
							yield* activate.run(
								{ executionId, workflowName: workflow._tag },
								{ attempt: 1, final: false, id: "activation" },
							);
							const result = yield* workflow.poll(executionId);
							assert(result._tag === "Some" && result.value._tag === "Complete");
							const exit = result.value.exit;
							expect(exit._tag === "Failure" && Cause.hasInterruptsOnly<unknown>(exit.cause)).toBe(
								true,
							);
						}
					}).pipe(Effect.provide(services));
				}).pipe(Effect.scoped);
			}),
		testTimeout,
	);
});
