import type { DbError } from "@ryot-app/contract/errors";
import { Context, type Effect, Schema } from "effect";

export const DeferredCompletion = Schema.Struct({
	executionId: Schema.String,
	workflowName: Schema.String,
	deferredName: Schema.String,
});
export type DeferredCompletion = typeof DeferredCompletion.Type;

/**
 * Records settled work's outcome on the workflow deferred it completes and wakes the waiting execution,
 * inside the transaction that settles the work, such as a job or an enrichment request. `error` is
 * null when the work succeeded.
 */
export class DeferredCompletions extends Context.Service<
	DeferredCompletions,
	{
		readonly complete: (
			target: DeferredCompletion,
			error: null | string,
		) => Effect.Effect<void, DbError>;
	}
>()("@ryot-app/kernel-backend/platform/jobs/completion/DeferredCompletions") {}
