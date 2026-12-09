import { sql, type SQLWrapper } from "drizzle-orm";
import { Schema } from "effect";

import { isOutdatedArtifact } from "#modules/pages/bundles/outdated";
import { type JobQueue, makeJobKind } from "#platform/jobs/queue";
import { job } from "#schema/tables/jobs";

export const PageArtifactRebuildJob = makeJobKind("page-artifact-rebuild", {
	payload: Schema.Struct({}),
});

export const queuePageArtifactRebuild = (jobs: JobQueue["Service"]) =>
	jobs.enqueue(PageArtifactRebuildJob, {}, { key: PageArtifactRebuildJob.name });

const rebuildPending = sql`exists (select 1 from ${job} where ${job.kind} = ${PageArtifactRebuildJob.name} and ${job.status} in ('queued', 'running'))`;

export const pageNeedsUpdate = (artifacts: {
	readonly draft: SQLWrapper;
	readonly published: SQLWrapper;
}) =>
	sql<boolean>`((${isOutdatedArtifact(artifacts.published)} or ${isOutdatedArtifact(artifacts.draft)}) and not ${rebuildPending})`;
