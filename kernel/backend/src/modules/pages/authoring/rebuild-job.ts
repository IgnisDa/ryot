import { Effect, Layer } from "effect";

import { JobQueue } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

import { PageArtifactRebuildJob, queuePageArtifactRebuild } from "./rebuild-queue";
import { PageAuthoringService } from "./service";

export const PageArtifactRebuildJobLive = registerJobHandler(PageArtifactRebuildJob, () =>
	Effect.flatMap(PageAuthoringService, (authoring) => authoring.rebuildStaleArtifacts()),
);

export const PageArtifactRebuildDispatcherLive = Layer.effectDiscard(
	Effect.flatMap(JobQueue, queuePageArtifactRebuild).pipe(
		Effect.catchCause((cause) => Effect.logError("page artifact rebuild scheduling failed", cause)),
	),
);
