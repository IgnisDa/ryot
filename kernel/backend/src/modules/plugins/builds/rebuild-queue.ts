import { sql, type SQLWrapper } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { ServerRelease } from "#platform/build-info";
import { type JobQueue, makeJobKind } from "#platform/jobs/queue";
import { job } from "#schema/tables/jobs";

export const PluginRevisionRebuildJob = makeJobKind("plugin-revision-rebuild", {
	payload: Schema.Struct({}),
});

export const queuePluginRevisionRebuild = (jobs: JobQueue["Service"]) =>
	jobs.enqueue(PluginRevisionRebuildJob, {}, { key: PluginRevisionRebuildJob.name });

/** Queues the rebuild job when any of `builtReleases` is not the server's release. */
export const queueStaleBuildRebuild = Effect.fn("queueStaleBuildRebuild")(function* (
	jobs: JobQueue["Service"],
	builtReleases: Iterable<string>,
) {
	const release = yield* ServerRelease;
	if ([...builtReleases].some((built) => built !== release)) {
		yield* queuePluginRevisionRebuild(jobs).pipe(Effect.catchTag("SchemaError", Effect.die));
	}
});

const rebuildPending = sql`exists (select 1 from ${job} where ${job.kind} = ${PluginRevisionRebuildJob.name} and ${job.status} in ('queued', 'running'))`;

export const pluginNeedsUpdate = (rebuildFailedRelease: SQLWrapper) =>
	sql<boolean>`(${rebuildFailedRelease} is not null and not ${rebuildPending})`;
