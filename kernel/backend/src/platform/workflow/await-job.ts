import { unknownToMessage } from "@ryot-app/contract/errors";
import { Effect, Option, Schema } from "effect";
import { DurableDeferred } from "effect/workflow";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { DatabaseSession } from "#platform/db/session";
import type { DeferredCompletion } from "#platform/jobs/completion";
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
 * Suspends the workflow until settled work completes the named durable deferred. `register` runs only
 * while the deferred is unrecorded, so a body that runs again after the completion registers nothing; it
 * hands the work the target to complete in the transaction that settles it.
 */
export const awaitCompletion = Effect.fnUntraced(function* <E, R>(
	name: string,
	register: (target: DeferredCompletion) => Effect.Effect<void, E, R>,
) {
	const engine = yield* WorkflowEngine;
	const instance = yield* WorkflowInstance;
	const deferred = DurableDeferred.make(`${yield* WorkflowStepScope}${name}`, {
		error: Schema.String,
	});
	if (Option.isNone(yield* engine.deferredResult(deferred))) {
		yield* register({
			deferredName: deferred.name,
			executionId: instance.executionId,
			workflowName: instance.workflow._tag,
		});
	}
	return yield* DurableDeferred.await(deferred);
});

/** Queues a job and suspends the workflow until the job settles for good. */
export const awaitJob = Effect.fnUntraced(function* <
	Payload extends JobPayloadSchema,
	E = never,
	R = never,
>(kind: JobKind<Payload>, payload: Payload["Type"], { admit, ...options }: AwaitJobOptions<E, R>) {
	const session = yield* DatabaseSession;
	const jobs = yield* JobQueue;
	return yield* awaitCompletion(`job/${kind.name}/${options.id}`, (completes) =>
		session
			.transaction(
				Effect.gen(function* () {
					if (admit !== undefined) {
						yield* admit;
					}
					yield* jobs.enqueue(kind, payload, { ...options, completes });
				}),
			)
			.pipe(Effect.mapError((error) => new JobFailed({ message: unknownToMessage(error) }))),
	).pipe(
		Effect.mapError((error) =>
			error instanceof JobFailed ? error : new JobFailed({ message: error }),
		),
	);
});
