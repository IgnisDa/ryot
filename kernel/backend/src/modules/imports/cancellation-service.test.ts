import { expect } from "bun:test";

import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { makeWorkflowEngine } from "#testing/effect";

import { ImportRunCancellationService } from "./cancellation-service";
import { ImportsRepository } from "./repository";

const runId = ImportRunId.make("run-1");
const scope = { runId, userId: UserId.make("user-1") };

type RunControl = Effect.Success<ReturnType<ImportsRepository["Service"]["getRunControlForUser"]>>;

class FakeCancellation extends Context.Service<
	FakeCancellation,
	{ readonly events: Effect.Effect<ReadonlyArray<unknown>> }
>()("@ryot-io/kernel-backend/modules/imports/cancellation-service.test/FakeCancellation") {}

const makeLayer = (run: RunControl) =>
	ImportRunCancellationService.layer.pipe(
		Layer.provideMerge(
			Layer.unwrap(
				Effect.gen(function* () {
					const events = yield* Ref.make<ReadonlyArray<unknown>>([]);
					let status = run?.status;
					return Layer.mergeAll(
						Layer.succeed(FakeCancellation, { events: Ref.get(events) }),
						Layer.succeed(
							WorkflowEngine,
							makeWorkflowEngine({
								interrupt: (workflow, executionId) =>
									Ref.update(events, (all) => [
										...all,
										{ executionId, workflowName: workflow._tag },
									]),
							}),
						),
						Layer.mock(ImportsRepository)({
							getRunControlForUser: (input) =>
								Effect.sync(() =>
									input.userId === scope.userId && run && status && input.runId === run.id
										? { ...run, status }
										: null,
								),
							cancelIngestion: () =>
								Ref.update(events, (all) => [...all, "requested"]).pipe(
									Effect.andThen(
										Effect.sync(() => {
											status = "cancelling";
											return true;
										}),
									),
								),
						}),
					);
				}),
			),
		),
	);

const integrationId = IntegrationId.make("integration-1");

for (const [integration, workflowName] of [
	[null, "ProcessImportRunWorkflow"],
	[integrationId, "ProcessIntegrationRunWorkflow"],
] as const) {
	layer(makeLayer({ id: runId, status: "pending", integrationId: integration }))((test) => {
		test.effect(
			`marks a pending run cancelling before interrupting ${workflowName}`,
			() =>
				Effect.gen(function* () {
					expect(yield* (yield* ImportRunCancellationService).cancelRun(scope)).toEqual({
						id: runId,
					});
					expect(yield* (yield* FakeCancellation).events).toEqual([
						"requested",
						{ workflowName, executionId: runId },
					]);
				}),
			testTimeout,
		);
	});
}

layer(makeLayer({ id: runId, integrationId, status: "cancelling" }))((test) => {
	test.effect(
		"interrupts again when a cancellation is repeated, in case the first never arrived",
		() =>
			Effect.gen(function* () {
				yield* (yield* ImportRunCancellationService).cancelRun(scope);
				expect(yield* (yield* FakeCancellation).events).toEqual([
					"requested",
					{ executionId: runId, workflowName: "ProcessIntegrationRunWorkflow" },
				]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ id: runId, integrationId, status: "cancelled" }))((test) => {
	test.effect(
		"accepts a repeated cancellation for a cancelled run",
		() =>
			Effect.gen(function* () {
				expect(yield* (yield* ImportRunCancellationService).cancelRun(scope)).toEqual({
					id: runId,
				});
				expect(yield* (yield* FakeCancellation).events).toEqual([]);
			}),
		testTimeout,
	);
});

for (const status of ["completed", "failed", "expired"] as const) {
	layer(makeLayer({ status, id: runId, integrationId: null }))((test) => {
		test.effect(
			`rejects cancellation for a ${status} run`,
			() =>
				Effect.gen(function* () {
					const error = yield* Effect.flip((yield* ImportRunCancellationService).cancelRun(scope));
					expect(error).toMatchObject({ reason: { runId, status, code: "run-not-cancellable" } });
					expect(yield* (yield* FakeCancellation).events).toEqual([]);
				}),
			testTimeout,
		);
	});
}

layer(makeLayer({ id: runId, integrationId, status: "running" }))((test) => {
	test.effect(
		"returns not found for missing and foreign runs",
		() =>
			Effect.gen(function* () {
				const service = yield* ImportRunCancellationService;
				for (const input of [
					{ ...scope, runId: ImportRunId.make("missing") },
					{ ...scope, userId: UserId.make("foreign-user") },
				]) {
					const error = yield* Effect.flip(service.cancelRun(input));
					expect(error).toMatchObject({ reason: { runId: input.runId, code: "run-not-found" } });
				}
				expect(yield* (yield* FakeCancellation).events).toEqual([]);
			}),
		testTimeout,
	);
});
