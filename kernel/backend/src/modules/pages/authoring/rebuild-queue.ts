import { Schema } from "effect";

import { type JobQueue, makeJobKind } from "#platform/jobs/queue";

export const PageArtifactRebuildJob = makeJobKind("page-artifact-rebuild", {
	payload: Schema.Struct({}),
});

export const queuePageArtifactRebuild = (jobs: JobQueue["Service"]) =>
	jobs.enqueue(PageArtifactRebuildJob, {}, { key: PageArtifactRebuildJob.name });
