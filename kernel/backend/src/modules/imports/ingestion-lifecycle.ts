import type {
	IngestionBatch,
	IngestionScope,
	IngestionSummary,
} from "@ryot-app/contract/modules/imports/ingestion";
import type {
	ImportRunFailureReason,
	ImportRunStatus,
} from "@ryot-app/contract/modules/imports/schemas";
import { Cause, Effect, Schema } from "effect";
import { DurableClock, Workflow } from "effect/workflow";
import { WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { makeActivity } from "#platform/workflow/scope";

import { IngestionExecution, type IngestionSettlementStatus } from "./execution-service";
import { ImportRunError, toWorkflowError } from "./runtime/workflow-errors";

const IngestionSettlementStatus = Schema.Literals(["failed", "completed", "cancelled"]);

/**
 * Settles one ingestion root's run. Each settlement prepares and finishes in its own activity;
 * `confirm` runs in the workflow body between them, and `false` retries the settlement after a
 * durable pause.
 */
export const makeIngestionLifecycle = <EB, RB, ER, RR, EC = never, RC = never>(input: {
	readonly scope: IngestionScope;
	readonly failureMessage: string;
	readonly release: Effect.Effect<void, ER, RR>;
	readonly failureReason?: ImportRunFailureReason;
	readonly confirm?: Effect.Effect<boolean, EC, RC>;
	readonly reconcile: (batch: IngestionBatch) => Effect.Effect<IngestionSummary, EB, RB>;
}) => {
	const settle = Effect.fnUntraced(function* (
		status: IngestionSettlementStatus,
		failureReason?: ImportRunFailureReason,
	) {
		const execution = yield* IngestionExecution;
		const reason = status === "failed" ? (failureReason ?? input.failureReason) : undefined;
		for (let attempt = 0; ; attempt++) {
			const prepared = yield* makeActivity({
				error: ImportRunError,
				name: `prepare-settlement:${status}:${attempt}`,
				success: Schema.NullOr(IngestionSettlementStatus),
				execute: execution
					.prepareSettlement({ status, scope: input.scope, reconcile: input.reconcile })
					.pipe(Effect.mapError(toWorkflowError)),
			});
			if (prepared === null) {
				return false;
			}
			if (input.confirm && !(yield* input.confirm)) {
				yield* DurableClock.sleep({
					duration: "1 second",
					name: `await-source-confirmation:${status}:${attempt}`,
				});
				continue;
			}
			return yield* makeActivity({
				error: ImportRunError,
				success: Schema.Boolean,
				name: `finish-settlement:${status}:${attempt}`,
				execute: execution
					.finishSettlement({
						status: prepared,
						scope: input.scope,
						...(reason ? { failureReason: reason } : {}),
					})
					.pipe(Effect.mapError(toWorkflowError)),
			});
		}
	});
	const finish = (status: IngestionSettlementStatus, failureReason?: ImportRunFailureReason) =>
		settle(status, failureReason).pipe(Effect.andThen(input.release));
	const settleIfCancelling = (status: undefined | ImportRunStatus) =>
		status === "cancelling" ? settle("cancelled").pipe(Effect.as(true)) : Effect.succeed(false);
	const settleOnInterrupt = Workflow.addFinalizer(() =>
		Effect.flatMap(WorkflowInstance, (instance) =>
			instance.interrupted
				? finish("cancelled").pipe(Effect.catchCause(Effect.logError))
				: Effect.void,
		),
	);
	const settleOnFailure = <A, E, R>(body: Effect.Effect<A, E, R>) =>
		body.pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const instance = yield* WorkflowInstance;
					if (instance.suspended && Cause.hasInterruptsOnly(cause)) {
						return yield* Effect.failCause(cause);
					}
					yield* Effect.logError(input.failureMessage, cause);
					return yield* finish("failed", toWorkflowError(Cause.squash(cause)).reason);
				}),
			),
		);
	return { settle, finish, settleOnFailure, settleOnInterrupt, settleIfCancelling };
};
