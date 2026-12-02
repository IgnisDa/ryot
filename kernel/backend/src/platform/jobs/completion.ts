import type { DbError } from "@ryot-app/contract/errors";
import { Context, type Effect, Schema } from "effect";

export const JobCompletion = Schema.Struct({
	executionId: Schema.String,
	workflowName: Schema.String,
	deferredName: Schema.String,
});
export type JobCompletion = typeof JobCompletion.Type;

/**
 * Records a settled job's outcome on the deferred it completes and wakes the waiting execution,
 * inside the transaction that settles the job. `error` is null when the job succeeded.
 */
export class JobCompletions extends Context.Service<
	JobCompletions,
	{
		readonly complete: (
			target: JobCompletion,
			error: null | string,
		) => Effect.Effect<void, DbError>;
	}
>()("@ryot-app/kernel-backend/platform/jobs/completion/JobCompletions") {}
