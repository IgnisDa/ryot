import { Layer } from "effect";

import { Broadcast } from "#platform/broadcast";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers, JobWorkerLive } from "#platform/jobs/worker";
import { PostgresWorkflowEngine } from "#platform/workflow/engine";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

const engineWithWorker = JobWorkerLive.pipe(
	Layer.provideMerge(
		PostgresWorkflowEngine.pipe(Layer.provide(WorkflowExecutionNotifications.layer)),
	),
);

const jobs = Layer.mergeAll(
	JobQueue.layer,
	JobHandlers.layer,
	Layer.effect(Broadcast, Broadcast.make),
);

/** The PostgreSQL engine, its job queue, and the worker that runs activations, on the provided database. */
export const runningPostgresWorkflowEngine = engineWithWorker.pipe(
	Layer.provideMerge(jobs),
	Layer.orDie,
);

// Each build persists workflows in its own migrated database.
export const postgresWorkflowEngineTestLayer = engineWithWorker.pipe(
	Layer.provide(jobs),
	Layer.provide(isolatedDatabaseLayer("workflow_engine")),
	Layer.orDie,
);
