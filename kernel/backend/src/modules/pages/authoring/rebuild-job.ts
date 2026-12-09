import { Effect, Layer, Schema } from "effect";

import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageAuthoringService } from "./service";

const PageArtifactRebuildJob = makeJobKind("page-artifact-rebuild", { payload: Schema.Struct({}) });

export const PageArtifactRebuildJobLive = registerJobHandler(PageArtifactRebuildJob, () =>
	Effect.flatMap(PageAuthoringService, (authoring) => authoring.rebuildStaleArtifacts()),
);

export const PageArtifactRebuildDispatcherLive = Layer.effectDiscard(
	Effect.flatMap(JobQueue, (jobs) =>
		jobs.enqueue(PageArtifactRebuildJob, {}, { key: PageArtifactRebuildJob.name }),
	).pipe(
		Effect.catchCause((cause) => Effect.logError("page artifact rebuild scheduling failed", cause)),
	),
);
