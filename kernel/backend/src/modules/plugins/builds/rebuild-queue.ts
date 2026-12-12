import { sql } from "drizzle-orm";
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

const dependencySchemaRemoved = (plugin: string) =>
	sql.raw(`exists (
		select 1 from plugin_revision named_by
		cross join lateral (
			select target -> 'owner' as owner, target ->> 'resource' as resource,
				target ->> 'entitySchemaSlug' as entity, target ->> 'eventSchemaSlug' as event,
				target ->> 'relationshipSchemaSlug' as relationship, '[]'::jsonb as properties
			from jsonb_array_elements(named_by.hooks) hook
			cross join lateral jsonb_array_elements(hook -> 'targets') target
			union all
			select fold -> 'subject' -> 'owner', 'entity', fold -> 'subject' ->> 'entitySchemaSlug', null, null, '[]'::jsonb
			from jsonb_array_elements(named_by.folds) fold
			union all
			select folded -> 'owner', 'event', null, folded ->> 'eventSchemaSlug', null, '[]'::jsonb
			from jsonb_array_elements(named_by.folds) fold
			cross join lateral jsonb_array_elements(fold -> 'events') folded
			union all
			select reading -> 'owner', 'entity', reading ->> 'entitySchemaSlug', null, null, reading -> 'properties'
			from jsonb_array_elements(named_by.folds) fold
			cross join lateral jsonb_array_elements(fold -> 'entityProperties') reading
		) named
		inner join plugin dependency on dependency.status = 'active'
			and dependency.package_id = named.owner ->> 'packageId'
			and case named.owner ->> 'scope'
				when 'system' then dependency.owner_user_id is null
				else dependency.owner_user_id = ${plugin}.owner_user_id end
		inner join plugin_revision declared on declared.id = dependency.active_revision_id
		where named_by.id = ${plugin}.active_revision_id
			and named.owner ->> 'kind' = 'package'
			and not case named.resource
				when 'entity' then exists (select 1 from jsonb_array_elements(declared.entity_schemas) declared_entity
					where declared_entity ->> 'slug' = named.entity
						and not exists (select 1 from jsonb_array_elements_text(named.properties) property
							where declared_entity -> 'propertiesSchema' -> 'fields' -> property is null))
				when 'event' then exists (select 1 from jsonb_array_elements(declared.entity_schemas) declared_entity
					where (named.entity is null or declared_entity ->> 'slug' = named.entity)
						and declared_entity -> 'eventSchemas' @> jsonb_build_array(jsonb_build_object('slug', named.event)))
				else declared.relationship_schemas @> jsonb_build_array(jsonb_build_object('slug', named.relationship))
			end
	)`);

export const pluginNeedsUpdate = (plugin: string) =>
	sql<boolean>`((${sql.raw(`${plugin}.rebuild_failed_release`)} is not null and not ${rebuildPending}) or ${dependencySchemaRemoved(plugin)})`;
