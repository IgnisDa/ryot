import { unknownToMessage } from "@ryot-app/contract/errors";
import { Effect, Option, Schema } from "effect";
import { DurableDeferred } from "effect/workflow";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { DatabaseSession } from "#platform/db/session";
import {
	type EnqueueOptions,
	type JobKind,
	type JobPayloadSchema,
	JobQueue,
} from "#platform/jobs/queue";

import { WorkflowStepScope } from "./scope";

type AwaitJobOptions<E = never, R = never> = Omit<EnqueueOptions, "id" | "key" | "completes"> & {
	/** Unique to this wait: a job already holding the ID completes nothing for it. */
	readonly id: string;
	/** Runs in the transaction that queues the job, so a failure queues nothing. */
	readonly admit?: Effect.Effect<void, E, R>;
};

/** The awaited job failed its last attempt, or could not be queued. */
export class JobFailed extends Schema.TaggedError<JobFailed, { readonly brand: unique symbol }>()(
	"JobFailed",
	{ message: Schema.String },
) {}

/**
 * Queues a job and suspends the workflow until the job settles for good. The job completes a durable
 * deferred in the transaction that settles it, which wakes the workflow; a body that runs again after
 * that finds the deferred and queues nothing.
 */
export const awaitJob = Effect.fnUntraced(function* <
	Payload extends JobPayloadSchema,
	E = never,
	R = never,
>(kind: JobKind<Payload>, payload: Payload["Type"], { admit, ...options }: AwaitJobOptions<E, R>) {
	const session = yield* DatabaseSession;
	const jobs = yield* JobQueue;
	const engine = yield* WorkflowEngine;
	const instance = yield* WorkflowInstance;
	const deferred = DurableDeferred.make(
		`${yield* WorkflowStepScope}job/${kind.name}/${options.id}`,
		{ error: Schema.String },
	);
	if (Option.isNone(yield* engine.deferredResult(deferred))) {
		yield* session
			.transaction(
				Effect.gen(function* () {
					if (admit !== undefined) {
						yield* admit;
					}
					yield* jobs.enqueue(kind, payload, {
						...options,
						completes: {
							deferredName: deferred.name,
							executionId: instance.executionId,
							workflowName: instance.workflow._tag,
						},
					});
				}),
			)
			.pipe(Effect.mapError((error) => new JobFailed({ message: unknownToMessage(error) })));
	}
	return yield* DurableDeferred.await(deferred).pipe(
		Effect.mapError((message) => new JobFailed({ message })),
	);
});
