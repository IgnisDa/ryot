import { DateTime, Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { makeWorkflowGarbageCollectionRepository } from "./workflow-repository";

export const collectExpiredWorkflows = Effect.fn("WorkflowGarbageCollector.runBatch")(function* () {
	const session = yield* DatabaseSession;
	const repository = yield* makeWorkflowGarbageCollectionRepository;
	const now = DateTime.toDate(yield* DateTime.now);
	const expiredTrees = yield* session.transaction(repository.expireTrees(now, 100));
	const executions = yield* repository.listPendingCleanup(1_000);
	for (const execution of executions) {
		yield* repository.clear(execution, now);
	}
	return { expiredTrees, clearedExecutions: executions.length };
});
