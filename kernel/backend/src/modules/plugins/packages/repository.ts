import { DbError } from "@ryot-io/contract/errors";
import { COLLECTION_MEMBERSHIP_SLUG } from "@ryot-io/contract/modules/collections/membership";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import type { PluginRevisionClient } from "@ryot-io/contract/modules/plugins/schemas";
import {
	type PluginPackageId,
	SandboxProviderId,
	SandboxScriptId,
} from "@ryot-io/contract/schema/brands";
import type { AppPropertyDefinition } from "@ryot-io/contract/schema/property-schema";
import { revisionDefinitions } from "@ryot-io/definitions/source";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { PluginClientArtifact } from "@ryot-io/plugin-client-contract";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { generateId } from "better-auth";
import {
	and,
	asc,
	count,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	like,
	ne,
	not,
	notExists,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { Context, Effect, Layer, Result, Schema } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { definitionText } from "#modules/definitions/text";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import {
	lockPluginIngestionForUser,
	PLUGIN_INGESTION_ADVISORY_LOCK_KEY,
} from "#modules/plugins/packages/ingestion-fence";
import { pluginSandboxAuthority } from "#modules/scripts/authorization/plugin-authority";
import { pluginRevisionSections } from "#platform/db/immutable-revisions";
import {
	scanInvalidPropertyValues,
	type SchemaPropertyRows,
} from "#platform/db/property-retirement";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

import { redactPluginConfig } from "../configuration/redaction";
import { PluginConfigRevisions } from "../configuration/revisions";
import { retainedUserSettings } from "../preferences/retained-settings";
import { pluginPointerFields, storedScriptFields } from "./persisted-projections";
import { normalizePluginSource, storedPluginScripts, verifyPluginClientArtifact } from "./pipeline";
import {
	type CascadeDataImpact,
	impactTargetDefinition,
	type SchemaDataImpact,
	type SchemaImpactTarget,
	type SignalImpactTarget,
} from "./schema-evolution";
import type {
	NormalizedPlugin,
	NormalizedPluginScript,
	PluginPersistenceIdentity,
	PluginRevision,
	PluginScriptDescriptor,
	PluginSourceFiles,
	StoredPlugin,
	StoredPluginIdentity,
} from "./types";
import { decodeRetainedManifest, type PluginRevisionIncompatibleError } from "./validation";

type PluginPointerRow = typeof schema.plugin.$inferSelect;

type PersistedScript = { readonly source: string } & Omit<NormalizedPluginScript, "entry">;

const retainedScriptExecution = (now: Date) => sql<boolean>`(exists (
	select 1 from ${schema.scriptRun} r
	where r.sandbox_script_id = ${schema.sandboxScript.id}
) or exists (
	select 1 from ${schema.scriptRun} r
	where r.plugin_revision_id = ${schema.sandboxScript.pluginRevisionId}
	and (r.status in ('queued', 'running') or r.artifacts_expire_at > ${now})
) or exists (
	select 1 from ${schema.sandboxWorkflowReference} w
	where w.script_id = ${schema.sandboxScript.id}
) or exists (
	select 1 from ${schema.sandboxWorkflowReference} w
	join ${schema.sandboxScript} pinned on pinned.id = w.script_id
	where pinned.plugin_revision_id = ${schema.sandboxScript.pluginRevisionId}
))`;

type ImpactRows = {
	readonly id: PgColumn;
	readonly table: PgTable;
	readonly where: SQL | undefined;
};

const impactPropertyRows = (pluginId: string, target: SchemaImpactTarget): SchemaPropertyRows => {
	if (target.type === "entity") {
		return {
			table: schema.entity,
			id: schema.entity.id,
			properties: schema.entity.properties,
			where: and(
				eq(schema.entity.entitySchemaPluginId, pluginId),
				eq(schema.entity.entitySchemaSlug, target.slug),
			),
		};
	}
	if (target.type === "relationship") {
		return {
			table: schema.relationship,
			id: schema.relationship.id,
			properties: schema.relationship.properties,
			where: and(
				eq(schema.relationship.relationshipSchemaPluginId, pluginId),
				eq(schema.relationship.relationshipSchemaSlug, target.slug),
			),
		};
	}
	return {
		table: schema.event,
		id: schema.event.id,
		properties: schema.event.properties,
		where: and(
			eq(schema.event.eventSchemaPluginId, pluginId),
			eq(schema.event.eventSchemaSlug, target.slug),
			sql`exists (
				select 1 from ${schema.entity} parent
				where parent.id = ${schema.event.entityId}
				and parent.entity_schema_plugin_id = ${pluginId}
				and parent.entity_schema_slug = ${target.entity}
			)`,
		),
	};
};

const impactRows = (
	pluginId: string,
	target: SchemaImpactTarget | SignalImpactTarget,
): ImpactRows =>
	target.type === "signal"
		? {
				table: schema.notificationSubscription,
				id: schema.notificationSubscription.id,
				where: and(
					eq(schema.notificationSubscription.signalSchemaPluginId, pluginId),
					eq(schema.notificationSubscription.signalSchemaSlug, target.slug),
				),
			}
		: impactPropertyRows(pluginId, target);

type CascadeTarget = CascadeDataImpact["target"];

/** The plugin's types an activation removes, whose rows its cascades leave uncounted. */
type RemovedTypes = {
	readonly entities: ReadonlyArray<string>;
	readonly relationships: ReadonlyArray<string>;
	readonly events: ReadonlyArray<Extract<CascadeTarget, { readonly type: "event" }>>;
};

const sqlList = (values: ReadonlyArray<string>) =>
	sql.join(
		values.map((value) => sql`${value}::text`),
		sql`, `,
	);

const entityIdsOf = (pluginId: string, slugs: ReadonlyArray<string>) =>
	sql`(select id from entity where entity_schema_plugin_id = ${pluginId} and entity_schema_slug in (${sqlList(slugs)}))`;

/** Whether `alias`, an event row, belongs to one of the removed event types. */
const ofRemovedEventType = (alias: SQL, pluginId: string, removed: RemovedTypes) =>
	removed.events.length === 0
		? sql`false`
		: sql`(${alias}.event_schema_plugin_id = ${pluginId} and exists (
				select 1 from entity parent where parent.id = ${alias}.entity_id
				and (parent.entity_schema_slug, ${alias}.event_schema_slug) in (${sql.join(
					removed.events.map(({ slug, entity }) => sql`(${entity}::text, ${slug}::text)`),
					sql`, `,
				)})
			))`;

/**
 * Whether `alias`, an event row, outlives the removed types' deletes: neither its type nor its item
 * is removed, nor, `withSession`, its session item.
 */
const outlivesRemoval = (
	alias: SQL,
	pluginId: string,
	removed: RemovedTypes,
	withSession: boolean,
) => {
	const ofRemovedEvent = ofRemovedEventType(alias, pluginId, removed);
	if (removed.entities.length === 0) {
		return sql`not ${ofRemovedEvent}`;
	}
	const deleted = entityIdsOf(pluginId, removed.entities);
	const session = withSession
		? sql` and (${alias}.session_entity_id is null or ${alias}.session_entity_id not in ${deleted})`
		: sql``;
	return sql`(${alias}.entity_id not in ${deleted}${session} and not ${ofRemovedEvent})`;
};

const isCollectionMembership = (alias: SQL) =>
	sql`(${alias}.relationship_schema_plugin_id is null and ${alias}.relationship_schema_slug = ${COLLECTION_MEMBERSHIP_SLUG})`;

/** Events referencing the `deleted` events, as `referrer`, that `owned` selects. */
const references = (deleted: SQL, owned: SQL) =>
	sql`from event_reference ref join event referrer on referrer.id = ref.referencing_event_id
		where ref.referenced_event_id in ${deleted} and ${owned}`;

/**
 * The rows deleting `target`'s rows deletes or rewrites through other types, as `from` clauses:
 * `shared` holds rows of other plugins or the kernel that no activation may touch, apart from
 * collection memberships, and `cascades` the counted rest.
 */
const cascadeRows = (pluginId: string, target: CascadeTarget, removed: RemovedTypes) => {
	const event = sql.raw("e");
	const relationship = sql.raw("r");
	const referrer = sql.raw("referrer");
	const ownedReferrer = sql`referrer.event_schema_plugin_id = ${pluginId} and ${outlivesRemoval(referrer, pluginId, removed, true)}`;
	const sharedReferrer = sql`referrer.event_schema_plugin_id is distinct from ${pluginId}`;
	if (target.type === "event") {
		const deleted = sql`(select id from event e where e.event_schema_plugin_id = ${pluginId}
			and e.event_schema_slug = ${target.slug} and exists (
				select 1 from entity parent where parent.id = e.entity_id
				and parent.entity_schema_plugin_id = ${pluginId} and parent.entity_schema_slug = ${target.entity}
			))`;
		return {
			shared: [references(deleted, sharedReferrer)],
			cascades: [
				[
					"references-cleared",
					sql`from (select distinct ref.referencing_event_id ${references(deleted, ownedReferrer)}) referrers`,
				],
			] as const,
		};
	}
	const items = entityIdsOf(pluginId, [target.slug]);
	const deleted = sql`(select id from event where entity_id in ${items} or session_entity_id in ${items})`;
	const linked = sql`(r.source_entity_id in ${items} or r.target_entity_id in ${items})`;
	return {
		shared: [
			sql`from event e where (e.entity_id in ${items} or e.session_entity_id in ${items})
				and e.event_schema_plugin_id is distinct from ${pluginId}`,
			sql`from relationship r where ${linked}
				and r.relationship_schema_plugin_id is distinct from ${pluginId}
				and not ${isCollectionMembership(relationship)}`,
			references(deleted, sharedReferrer),
		],
		cascades: [
			[
				"linked-events-removed",
				sql`from event e where e.session_entity_id in ${items} and e.event_schema_plugin_id = ${pluginId}
					and ${outlivesRemoval(event, pluginId, removed, false)}`,
			],
			[
				"links-removed",
				sql`from relationship r where ${linked} and r.relationship_schema_plugin_id = ${pluginId}${
					removed.relationships.length === 0
						? sql``
						: sql` and r.relationship_schema_slug not in (${sqlList(removed.relationships)})`
				}`,
			],
			[
				"collection-memberships-removed",
				sql`from relationship r where ${linked} and ${isCollectionMembership(relationship)}`,
			],
			[
				"references-cleared",
				sql`from (select distinct ref.referencing_event_id ${references(deleted, ownedReferrer)}) referrers`,
			],
		] as const,
	};
};

const impactKey = (target: SchemaImpactTarget, property: string) =>
	JSON.stringify([target.type, target.slug, "entity" in target ? target.entity : null, property]);

const pendingRevisionScript = sql<boolean>`exists (
	select 1 from ${schema.pluginPendingActivation} p
	where p.revision_id = ${schema.sandboxScript.pluginRevisionId}
)`;

const workspaceBuiltScript = sql<boolean>`exists (
	select 1 from ${schema.pluginDraft} w
	where w.built_revision_id = ${schema.sandboxScript.pluginRevisionId}
)`;

const providerRows = (pluginId: string, providers: PluginManifest["providers"]) =>
	providers.map((provider) => ({
		pluginId,
		slug: provider.slug,
		information: provider.information,
		name: definitionText(pluginId, provider.name),
		rootEntitySchemaSlug: provider.rootEntitySchemaSlug,
	}));

export type UnreadablePrivatePlugin = StoredPluginIdentity & {
	readonly status: string;
	readonly contentHash: string;
	readonly unreadable: PluginRevisionIncompatibleError;
};

type UnreadableRevision = {
	readonly id: string;
	readonly pluginId: string;
	readonly contentHash: string;
	readonly unreadable: PluginRevisionIncompatibleError;
};

type LoadedPluginRevision = PluginRevision & {
	readonly id: string;
	readonly version: string;
	readonly pluginId: string;
	readonly compiledHashes: Readonly<Record<string, string>>;
};

const revisionFields = {
	id: schema.pluginRevision.id,
	packageId: schema.plugin.packageId,
	pluginId: schema.pluginRevision.pluginId,
	manifest: schema.pluginRevision.manifest,
	contentHash: schema.pluginRevision.contentHash,
};

type RevisionRow = { readonly packageId: PluginPackageId } & Pick<
	typeof schema.pluginRevision.$inferSelect,
	"id" | "manifest" | "pluginId" | "contentHash"
>;

const decodedManifestLimit = 256;

// A revision's manifest never changes, and decoding a large one dominates plugin reads, so decoded manifests are
// kept by revision ID.
const makeManifestDecoder = () => {
	const decoded = new Map<string, PluginManifest>();
	return (revisionId: string, manifest: unknown, pluginId: string) => {
		const cached = decoded.get(revisionId);
		if (cached) {
			return Effect.succeed(cached);
		}
		return Effect.tap(decodeRetainedManifest(manifest, pluginId), (value) =>
			Effect.sync(() => {
				const oldest = decoded.keys().next();
				if (decoded.size >= decodedManifestLimit && !oldest.done) {
					decoded.delete(oldest.value);
				}
				decoded.set(revisionId, value);
			}),
		);
	};
};
type ManifestDecoder = ReturnType<typeof makeManifestDecoder>;

const toLoadedRevision = Effect.fn(function* (
	row: RevisionRow,
	scripts: ReadonlyArray<{ readonly slug: string; readonly contentHash: string }>,
	decode: ManifestDecoder,
) {
	const decoded = yield* Effect.result(decode(row.id, row.manifest, row.pluginId));
	if (Result.isFailure(decoded)) {
		return {
			id: row.id,
			pluginId: row.pluginId,
			unreadable: decoded.failure,
			contentHash: row.contentHash,
		} satisfies UnreadableRevision;
	}
	const manifest = decoded.success;
	const storedHashes = new Map(scripts.map((script) => [script.slug, script.contentHash]));
	const compiledHashes: Record<string, string> = {};
	const descriptors: Array<PluginScriptDescriptor> = [];
	for (const script of manifest.scripts) {
		for (const { slug, metadata } of storedPluginScripts(script)) {
			const contentHash = storedHashes.get(slug);
			if (!contentHash) {
				return yield* new DbError({
					message: `Plugin ${row.packageId} is missing compiled script ${slug}`,
				});
			}
			compiledHashes[slug] = contentHash;
			descriptors.push({ slug, metadata, contentHash, name: script.name, entry: script.entry });
		}
	}
	return {
		manifest,
		id: row.id,
		compiledHashes,
		scripts: descriptors,
		pluginId: row.pluginId,
		contentHash: row.contentHash,
		version: manifest.metadata.version,
	} satisfies LoadedPluginRevision;
});

const loadRevisionsForSession = (database: DatabaseSession["Service"], decode: ManifestDecoder) =>
	Effect.fn("PluginRepository.loadRevisions")(function* (ids: ReadonlyArray<string>) {
		const rows = yield* database.run((db) =>
			db
				.select(revisionFields)
				.from(schema.pluginRevision)
				.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginRevision.pluginId))
				.where(inArray(schema.pluginRevision.id, ids)),
		);
		const scripts = yield* database.run((db) =>
			db
				.select({
					slug: schema.sandboxScript.slug,
					contentHash: schema.sandboxScript.contentHash,
					pluginRevisionId: schema.sandboxScript.pluginRevisionId,
				})
				.from(schema.sandboxScript)
				.where(inArray(schema.sandboxScript.pluginRevisionId, ids)),
		);
		return yield* Effect.forEach(rows, (row) =>
			toLoadedRevision(
				row,
				scripts.filter(({ pluginRevisionId }) => pluginRevisionId === row.id),
				decode,
			),
		);
	});

const readableRevision = (revision: UnreadableRevision | LoadedPluginRevision) =>
	"unreadable" in revision ? Effect.fail(revision.unreadable) : Effect.succeed(revision);

const lookupRetainedRevisionForSession = (
	loadRevisions: ReturnType<typeof loadRevisionsForSession>,
) =>
	Effect.fn("PluginRepository.lookupRetainedRevision")(function* (pluginRevisionId: string) {
		const [revision] = yield* loadRevisions([pluginRevisionId]);
		if (!revision) {
			return yield* new DbError({
				message: `Plugin revision ${pluginRevisionId} is not persisted`,
			});
		}
		return revision;
	});

const pluginIdentity = (pointer: PluginPointerRow): StoredPluginIdentity =>
	pointer.ownerId === null
		? {
				ownerId: null,
				id: pointer.id,
				scope: "system",
				packageId: pointer.packageId,
				activationId: pointer.activationId,
			}
		: {
				scope: "user",
				id: pointer.id,
				ownerId: pointer.ownerId,
				packageId: pointer.packageId,
				activationId: pointer.activationId,
			};

const toStoredPlugin = (pointer: PluginPointerRow, revision: LoadedPluginRevision) =>
	({
		...pluginIdentity(pointer),
		status: pointer.status,
		scripts: revision.scripts,
		manifest: revision.manifest,
		contentHash: revision.contentHash,
	}) satisfies StoredPlugin;

const toRetainedPlugin = (
	pointer: PluginPointerRow,
	revision: UnreadableRevision | LoadedPluginRevision,
): StoredPlugin | UnreadablePrivatePlugin =>
	"unreadable" in revision
		? {
				...pluginIdentity(pointer),
				status: pointer.status,
				unreadable: revision.unreadable,
				contentHash: revision.contentHash,
			}
		: toStoredPlugin(pointer, revision);

export class PluginRepository extends Context.Service<PluginRepository>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/repository/PluginRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const decodeManifest = makeManifestDecoder();
			const loadRevisions = loadRevisionsForSession(database, decodeManifest);
			const lookupRetainedRevision = lookupRetainedRevisionForSession(loadRevisions);
			const lookupRevision = (pluginRevisionId: string) =>
				Effect.flatMap(lookupRetainedRevision(pluginRevisionId), readableRevision);
			const configs = yield* PluginConfigRevisions;
			const definitions = yield* DefinitionRepository;
			const artifacts = yield* ClientArtifactsRepository;
			const lockIngestion = Effect.fn("PluginRepository.lockIngestion")(function* () {
				yield* database.run((db) =>
					db.execute(
						sql`select pg_advisory_xact_lock(hashtext(${PLUGIN_INGESTION_ADVISORY_LOCK_KEY}))`,
					),
				);
			});
			const hasValidatedSystemDefinitions = Effect.fn(
				"PluginRepository.hasValidatedSystemDefinitions",
			)(function* (fingerprint: string) {
				const [row] = yield* database.run((db) =>
					db.select().from(schema.systemDefinitionValidation),
				);
				return row?.fingerprint === fingerprint;
			});
			const recordSystemDefinitionValidation = Effect.fn(
				"PluginRepository.recordSystemDefinitionValidation",
			)(function* (fingerprint: string) {
				yield* database.run((db) =>
					db
						.insert(schema.systemDefinitionValidation)
						.values({ fingerprint })
						.onConflictDoUpdate({
							set: { fingerprint },
							target: schema.systemDefinitionValidation.singleton,
						}),
				);
			});
			const tryLockIngestion = Effect.fn("PluginRepository.tryLockIngestion")(function* () {
				const [row] = yield* database.run((db) =>
					db
						.select({
							acquired: sql<boolean>`pg_try_advisory_xact_lock(hashtext(${PLUGIN_INGESTION_ADVISORY_LOCK_KEY}))`,
						})
						.from(sql`(select 1) as admission`),
				);
				return row?.acquired === true;
			});
			const hasLiveWorkflowReferences = Effect.fn("PluginRepository.hasLiveWorkflowReferences")(
				function* () {
					const [row] = yield* database.run((db) =>
						db
							.select({ executionId: schema.sandboxWorkflowReference.executionId })
							.from(schema.sandboxWorkflowReference)
							.limit(1),
					);
					return row !== undefined;
				},
			);

			const lockIngestionForUser = Effect.fn("PluginRepository.lockIngestionForUser")(
				(userId: string) => lockPluginIngestionForUser(database, userId),
			);

			const toRetainedPlugins = Effect.fn(function* (rows: ReadonlyArray<PluginPointerRow>) {
				const revisions = yield* loadRevisions(
					rows.flatMap(({ activeRevisionId }) => (activeRevisionId ? [activeRevisionId] : [])),
				);
				const revisionsById = new Map(revisions.map((revision) => [revision.id, revision]));
				return yield* Effect.forEach(rows, (row) => {
					const revision = row.activeRevisionId
						? revisionsById.get(row.activeRevisionId)
						: undefined;
					return revision
						? Effect.succeed(toRetainedPlugin(row, revision))
						: new DbError({ message: `Plugin ${row.packageId} has no retained active revision` });
				});
			});
			const toStoredPlugins = Effect.fn(function* (rows: ReadonlyArray<PluginPointerRow>) {
				return yield* Effect.forEach(yield* toRetainedPlugins(rows), (plugin) =>
					"unreadable" in plugin ? Effect.fail(plugin.unreadable) : Effect.succeed(plugin),
				);
			});

			const activeSystem = and(eq(schema.plugin.status, "active"), isNull(schema.plugin.ownerId));

			const listActiveSystemPlugins = Effect.fn("PluginRepository.listActiveSystemPlugins")(
				function* (limit?: number) {
					const rows = yield* database.run((db) => {
						const query = db
							.select(pluginPointerFields)
							.from(schema.plugin)
							.where(activeSystem)
							.orderBy(asc(schema.plugin.packageId));
						return limit === undefined ? query : query.limit(limit);
					});
					return yield* toStoredPlugins(rows);
				},
			);

			const findActiveSystemPluginByPackageId = Effect.fn(
				"PluginRepository.findActiveSystemPluginByPackageId",
			)(function* (packageId: PluginPackageId) {
				const rows = yield* database.run((db) =>
					db
						.select(pluginPointerFields)
						.from(schema.plugin)
						.where(and(activeSystem, eq(schema.plugin.packageId, packageId)))
						.limit(1),
				);
				const [plugin] = yield* toStoredPlugins(rows);
				return plugin ?? null;
			});
			const findActiveSystemPluginById = Effect.fn("PluginRepository.findActiveSystemPluginById")(
				function* (pluginId: string) {
					const rows = yield* database.run((db) =>
						db
							.select(pluginPointerFields)
							.from(schema.plugin)
							.where(and(activeSystem, eq(schema.plugin.id, pluginId)))
							.limit(1),
					);
					const [plugin] = yield* toStoredPlugins(rows);
					return plugin ?? null;
				},
			);
			const findPrivateByPackageIdForUser = Effect.fn(
				"PluginRepository.findPrivateByPackageIdForUser",
			)(function* (packageId: PluginPackageId, userId: string) {
				const rows = yield* database.run((db) =>
					db
						.select(pluginPointerFields)
						.from(schema.plugin)
						.where(and(eq(schema.plugin.packageId, packageId), eq(schema.plugin.ownerId, userId)))
						.limit(1),
				);
				const [row] = rows;
				return row?.activeRevisionId ? { ...pluginIdentity(row), status: row.status } : null;
			});
			const findUninstalledActivation = Effect.fn("PluginRepository.findUninstalledActivation")(
				function* (activationId: string) {
					const [uninstalled] = yield* database.run((db) =>
						db
							.select({
								pluginId: schema.plugin.id,
								ownerId: schema.plugin.ownerId,
								installationId: schema.pluginInstallation.id,
							})
							.from(schema.plugin)
							.leftJoin(
								schema.pluginInstallation,
								and(
									eq(schema.pluginInstallation.pluginId, schema.plugin.id),
									eq(schema.pluginInstallation.userId, schema.plugin.ownerId),
								),
							)
							.where(
								and(
									eq(schema.plugin.activationId, activationId),
									not(eq(schema.plugin.status, "active")),
								),
							)
							.limit(1),
					);
					return uninstalled ?? null;
				},
			);

			const listActiveHttpRateLimits = Effect.fn("PluginRepository.listActiveHttpRateLimits")(
				function* () {
					const rows = yield* database.run((db) =>
						db
							.select({
								id: schema.plugin.id,
								packageId: schema.plugin.packageId,
								httpRateLimits: schema.pluginRevision.httpRateLimits,
							})
							.from(schema.plugin)
							.innerJoin(
								schema.pluginRevision,
								eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
							)
							.where(activeSystem)
							.orderBy(asc(schema.plugin.packageId)),
					);
					return Array.from(rows, ({ id, ...row }) => ({ ...row, owner: definitionOwner(id) }));
				},
			);

			const findKernelScript = Effect.fn("PluginRepository.findKernelScript")(function* (
				slug: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select(storedScriptFields)
						.from(schema.kernelScript)
						.innerJoin(
							schema.sandboxScript,
							eq(schema.sandboxScript.id, schema.kernelScript.scriptId),
						)
						.where(eq(schema.kernelScript.slug, slug))
						.limit(1),
				);
				return row ? { ...row, id: SandboxScriptId.make(row.id) } : null;
			});

			const readPrivateForUser = Effect.fn("PluginRepository.readPrivateForUser")(function* (
				userId: string,
				limit?: number,
			) {
				const rows = yield* database.run((db) => {
					const query = db
						.select(pluginPointerFields)
						.from(schema.plugin)
						.where(
							and(
								eq(schema.plugin.status, "active"),
								isNotNull(schema.plugin.ownerId),
								eq(schema.plugin.ownerId, userId),
							),
						);
					return limit === undefined ? query : query.limit(limit);
				});
				return yield* toRetainedPlugins(rows);
			});
			/** The user's private plugins this release can read; the others can't run anywhere. */
			const listPrivateForUser = Effect.fn("PluginRepository.listPrivateForUser")(function* (
				userId: string,
				limit?: number,
			) {
				return (yield* readPrivateForUser(userId, limit)).filter(
					(plugin): plugin is StoredPlugin => !("unreadable" in plugin),
				);
			});
			const listUnreadablePrivateForUser = Effect.fn(
				"PluginRepository.listUnreadablePrivateForUser",
			)(function* (userId: string) {
				return (yield* readPrivateForUser(userId)).filter(
					(plugin): plugin is UnreadablePrivatePlugin => "unreadable" in plugin,
				);
			});

			const findPrivateByIdForUser = Effect.fn("PluginRepository.findPrivateByIdForUser")(
				function* (pluginId: string, userId: string) {
					const [row] = yield* database.run((db) =>
						db
							.select(pluginPointerFields)
							.from(schema.plugin)
							.where(
								and(
									eq(schema.plugin.id, pluginId),
									eq(schema.plugin.status, "active"),
									isNotNull(schema.plugin.ownerId),
									eq(schema.plugin.ownerId, userId),
								),
							)
							.limit(1),
					);
					if (!row?.activeRevisionId) {
						return null;
					}
					return toStoredPlugin(row, yield* lookupRevision(row.activeRevisionId));
				},
			);
			/**
			 * A private plugin to update or uninstall, or an uninstalled one to reinstall over its last
			 * revision, which works even when this release can't read it.
			 */
			const findPrivateTargetForUser = Effect.fn("PluginRepository.findPrivateTargetForUser")(
				function* (pluginId: string, userId: string, status: "active" | "inactive" = "active") {
					const [row] = yield* database.run((db) =>
						db
							.select(pluginPointerFields)
							.from(schema.plugin)
							.where(
								and(
									eq(schema.plugin.id, pluginId),
									eq(schema.plugin.status, status),
									isNotNull(schema.plugin.ownerId),
									eq(schema.plugin.ownerId, userId),
								),
							)
							.limit(1),
					);
					if (!row?.activeRevisionId) {
						return null;
					}
					return toRetainedPlugin(row, yield* lookupRetainedRevision(row.activeRevisionId));
				},
			);

			const listPrivatePluginIds = Effect.fn("PluginRepository.listPrivatePluginIds")(function* () {
				const rows = yield* database.run((db) =>
					db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.where(and(eq(schema.plugin.status, "active"), isNotNull(schema.plugin.ownerId)))
						.orderBy(asc(schema.plugin.id)),
				);
				return rows.map(({ id }) => id);
			});
			const findActiveRetainedManifest = Effect.fn("PluginRepository.findActiveRetainedManifest")(
				function* (pluginId: string) {
					const [row] = yield* database.run((db) =>
						db
							.select({ manifest: schema.pluginRevision.manifest })
							.from(schema.plugin)
							.innerJoin(
								schema.pluginRevision,
								eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
							)
							.where(eq(schema.plugin.id, pluginId))
							.limit(1),
					);
					const manifest: unknown = row?.manifest;
					return manifest;
				},
			);

			const listPortablePluginMetadata = Effect.fn("PluginRepository.listPortablePluginMetadata")(
				function* () {
					const rows = yield* database.run((db) =>
						db
							.select({
								id: schema.plugin.id,
								packageId: schema.plugin.packageId,
								activeRevisionId: schema.plugin.activeRevisionId,
							})
							.from(schema.plugin)
							.where(activeSystem)
							.orderBy(asc(schema.plugin.packageId)),
					);
					const revisions = yield* loadRevisions(
						rows.flatMap(({ activeRevisionId }) => (activeRevisionId ? [activeRevisionId] : [])),
					);
					const revisionsById = new Map(
						(yield* Effect.forEach(revisions, readableRevision)).map((revision) => [
							revision.id,
							revision,
						]),
					);
					return rows.flatMap(({ id, activeRevisionId }) => {
						const revision = activeRevisionId ? revisionsById.get(activeRevisionId) : undefined;
						if (!revision) {
							return [];
						}
						const manifest = revision.manifest;
						return [
							{
								id,
								client: manifest.client,
								version: revision.version,
								metadata: manifest.metadata,
								contentHash: revision.contentHash,
								configSchema: manifest.configSchema,
								packageId: manifest.metadata.packageId,
								integrationProviders: manifest.integrationProviders,
								signalSchemaSlugs: manifest.signalSchemas.map(
									({ slug: signalSchemaSlug }) => signalSchemaSlug,
								),
								relationshipSchemaSlugs: manifest.relationshipSchemas.map(
									({ slug: relationshipSchemaSlug }) => relationshipSchemaSlug,
								),
							},
						];
					});
				},
			);

			const resolveProviderBySlugs = Effect.fn("PluginRepository.resolveProviderBySlugs")(
				function* (input: { pluginId: string; providerSlug: string }) {
					const [row] = yield* database.run((db) =>
						db
							.select({
								id: schema.sandboxProvider.id,
								entitySchemaSlug: schema.sandboxProvider.rootEntitySchemaSlug,
							})
							.from(schema.sandboxProvider)
							.innerJoin(schema.plugin, eq(schema.plugin.id, schema.sandboxProvider.pluginId))
							.where(
								and(
									eq(schema.plugin.status, "active"),
									eq(schema.sandboxProvider.slug, input.providerSlug),
									eq(schema.sandboxProvider.pluginId, input.pluginId),
								),
							)
							.limit(1),
					);
					return row ? { ...row, id: SandboxProviderId.make(row.id) } : null;
				},
			);

			const hasEntityReferences = Effect.fn("PluginRepository.hasEntityReferences")(function* (
				pluginId: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ id: schema.entity.id })
						.from(schema.entity)
						.leftJoin(
							schema.sandboxProvider,
							eq(schema.entity.providerId, schema.sandboxProvider.id),
						)
						.where(
							or(
								eq(schema.entity.entitySchemaPluginId, pluginId),
								eq(schema.sandboxProvider.pluginId, pluginId),
							),
						)
						.limit(1),
				);
				return row !== undefined;
			});

			const hasIntegrationReferences = Effect.fn("PluginRepository.hasIntegrationReferences")(
				function* (input: { pluginId: string; pluginInstallationId?: string }) {
					const [row] = yield* database.run((db) =>
						db
							.select({ id: schema.integration.id })
							.from(schema.integration)
							.innerJoin(
								schema.pluginInstallation,
								eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
							)
							.where(
								and(
									eq(schema.pluginInstallation.pluginId, input.pluginId),
									input.pluginInstallationId
										? eq(schema.pluginInstallation.id, input.pluginInstallationId)
										: undefined,
								),
							)
							.limit(1),
					);
					return row !== undefined;
				},
			);

			const hasDefinitionReferences = Effect.fn("PluginRepository.hasDefinitionReferences")(
				function* (pluginId: string) {
					const [relationship] = yield* database.run((db) =>
						db
							.select({ id: schema.relationship.id })
							.from(schema.relationship)
							.where(eq(schema.relationship.relationshipSchemaPluginId, pluginId))
							.limit(1),
					);
					if (relationship) {
						return true;
					}

					const [subscription] = yield* database.run((db) =>
						db
							.select({ id: schema.notificationSubscription.id })
							.from(schema.notificationSubscription)
							.where(eq(schema.notificationSubscription.signalSchemaPluginId, pluginId))
							.limit(1),
					);
					if (subscription) {
						return true;
					}
					return false;
				},
			);
			const findReferencedRemovedDeclarations = Effect.fn(
				"PluginRepository.findReferencedRemovedDeclarations",
			)(function* (previous: StoredPlugin, next: PluginManifest) {
				const removedProviders = previous.manifest.providers.filter(
					({ slug }) => !next.providers.some((provider) => provider.slug === slug),
				);
				const removedIntegrationProviders = previous.manifest.integrationProviders.filter(
					({ slug }) => !next.integrationProviders.some((provider) => provider.slug === slug),
				);
				const removedOperations = previous.manifest.operations.filter(
					({ slug }) => !next.operations.some((operation) => operation.slug === slug),
				);
				const removedExports = Object.keys(previous.manifest.client?.exports ?? {}).filter(
					(name) => !Object.hasOwn(next.client?.exports ?? {}, name),
				);
				const referenced = new Set<string>();
				if (removedProviders.length > 0) {
					const rows = yield* database.run((db) =>
						db
							.select({ slug: schema.sandboxProvider.slug })
							.from(schema.entity)
							.innerJoin(
								schema.sandboxProvider,
								eq(schema.entity.providerId, schema.sandboxProvider.id),
							)
							.where(
								and(
									eq(schema.sandboxProvider.pluginId, previous.id),
									inArray(
										schema.sandboxProvider.slug,
										removedProviders.map(({ slug }) => slug),
									),
								),
							),
					);
					for (const row of rows) {
						referenced.add(`provider:${row.slug}`);
					}
				}
				if (removedIntegrationProviders.length > 0) {
					const rows = yield* database.run((db) =>
						db
							.select({ provider: schema.integration.provider })
							.from(schema.integration)
							.innerJoin(
								schema.pluginInstallation,
								eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
							)
							.where(
								and(
									eq(schema.pluginInstallation.pluginId, previous.id),
									inArray(
										schema.integration.provider,
										removedIntegrationProviders.map(({ slug }) => slug),
									),
								),
							),
					);
					for (const row of rows) {
						referenced.add(`integration-provider:${row.provider}`);
					}
				}
				if (removedExports.length > 0 || removedOperations.length > 0) {
					const consumers = yield* database.run((db) =>
						db
							.select({ ownerId: schema.plugin.ownerId, manifest: schema.pluginRevision.manifest })
							.from(schema.plugin)
							.innerJoin(
								schema.pluginRevision,
								eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
							)
							.where(
								and(eq(schema.plugin.status, "active"), not(eq(schema.plugin.id, previous.id))),
							),
					);
					const scope = previous.scope;
					if (
						consumers.some(({ ownerId, manifest }) =>
							Object.values(manifest.dependencies ?? {}).some(
								(reference) =>
									reference.packageId === previous.packageId &&
									reference.scope === scope &&
									(scope === "system" || ownerId === null || ownerId === previous.ownerId),
							),
						)
					) {
						for (const name of removedExports) {
							referenced.add(`client-export:${name}`);
						}
						for (const { slug } of removedOperations) {
							referenced.add(`operation:${slug}`);
						}
					}
				}
				return [...referenced].sort();
			});

			const findByContentHash = Effect.fn("PluginRepository.findByContentHash")(function* (
				input: PluginPersistenceIdentity & {
					readonly contentHash: string;
					readonly packageId: PluginPackageId;
				},
			) {
				const [row] = yield* database.run((db) =>
					db
						.select(pluginPointerFields)
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								eq(schema.plugin.packageId, input.packageId),
								input.pluginId ? eq(schema.plugin.id, input.pluginId) : undefined,
								eq(schema.plugin.status, "active"),
								eq(schema.pluginRevision.contentHash, input.contentHash),
								input.ownerId === null
									? isNull(schema.plugin.ownerId)
									: eq(schema.plugin.ownerId, input.ownerId),
							),
						)
						.limit(1),
				);
				if (!row?.activeRevisionId) {
					return null;
				}
				return toStoredPlugin(row, yield* lookupRevision(row.activeRevisionId));
			});

			const findTestSupportOperationResult = Effect.fn(
				"PluginRepository.findTestSupportOperationResult",
			)(function* (identity: { readonly pluginId: string }) {
				const [plugin] = yield* database.run((db) =>
					db
						.select({
							id: schema.plugin.id,
							activationId: schema.plugin.activationId,
							activeRevisionId: schema.plugin.activeRevisionId,
						})
						.from(schema.plugin)
						.where(
							and(
								eq(schema.plugin.id, identity.pluginId),
								eq(schema.plugin.status, "active"),
								isNull(schema.plugin.ownerId),
							),
						)
						.limit(1),
				);
				if (!plugin?.activeRevisionId) {
					return null;
				}
				const activeRevisionId = plugin.activeRevisionId;
				const scripts = yield* database.run((db) =>
					db
						.select({ id: schema.sandboxScript.id, slug: schema.sandboxScript.slug })
						.from(schema.sandboxScript)
						.where(eq(schema.sandboxScript.pluginRevisionId, activeRevisionId))
						.orderBy(asc(schema.sandboxScript.slug)),
				);
				return {
					...plugin,
					scripts,
					activeRevisionId,
					installationId: null,
					configRevisionId: null,
				};
			});

			const isActiveRevision = Effect.fn("PluginRepository.isActiveRevision")(function* (input: {
				readonly pluginId: string;
				readonly contentHash: string;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								eq(schema.plugin.id, input.pluginId),
								eq(schema.plugin.status, "active"),
								eq(schema.pluginRevision.contentHash, input.contentHash),
							),
						)
						.limit(1),
				);
				return row !== undefined;
			});

			const listRevisionCatalogs = Effect.fn("PluginRepository.listRevisionCatalogs")(function* (
				pluginRevisionId: string,
			) {
				const rows = yield* database.run((db) =>
					db
						.select({
							locale: schema.pluginRevisionCatalog.locale,
							catalog: schema.pluginRevisionCatalog.catalog,
						})
						.from(schema.pluginRevisionCatalog)
						.where(eq(schema.pluginRevisionCatalog.pluginRevisionId, pluginRevisionId)),
				);
				return Object.fromEntries(rows.map(({ locale, catalog }) => [locale, catalog]));
			});

			const loadSource = Effect.fn("PluginRepository.loadSource")(function* (hash: string) {
				const rows = yield* database.run((db) =>
					db
						.select({
							path: schema.pluginSourceFile.path,
							contents: schema.pluginSourceFile.contents,
						})
						.from(schema.pluginSourceFile)
						.where(eq(schema.pluginSourceFile.sourceHash, hash)),
				);
				const files = Object.fromEntries(
					rows
						.map(({ path, contents }) => [path, new Uint8Array(contents)] as const)
						.sort(([left], [right]) => compareCodeUnits(left, right)),
				);
				if (pluginSourceHash(files) !== hash) {
					return yield* new DbError({ message: `Plugin source ${hash} does not match its files` });
				}
				const source: PluginSourceFiles = { hash, files };
				return source;
			});

			/** The `client/` and `shared/` files of a stored source, which client builds read. */
			const loadClientSource = Effect.fn("PluginRepository.loadClientSource")(function* (
				hash: string,
			) {
				const rows = yield* database.run((db) =>
					db
						.select({
							path: schema.pluginSourceFile.path,
							contents: schema.pluginSourceFile.contents,
						})
						.from(schema.pluginSourceFile)
						.where(
							and(
								eq(schema.pluginSourceFile.sourceHash, hash),
								or(
									like(schema.pluginSourceFile.path, "client/%"),
									like(schema.pluginSourceFile.path, "shared/%"),
								),
							),
						),
				);
				return Object.fromEntries(
					rows.map(({ path, contents }) => [path, new Uint8Array(contents)] as const),
				);
			});

			const persistSource = Effect.fn("PluginRepository.persistSource")(function* (
				source: PluginSourceFiles,
			) {
				if (pluginSourceHash(source.files) !== source.hash) {
					return yield* new DbError({ message: "Plugin source hash does not match its files" });
				}
				const insert = database.run((db) =>
					db
						.insert(schema.pluginSource)
						.values({ hash: source.hash })
						.onConflictDoNothing()
						.returning({ hash: schema.pluginSource.hash }),
				);
				// Locking a reused source keeps the garbage collector from deleting it before the revision
				// referencing it commits; one it deleted first is inserted again.
				const reuse = database.run((db) =>
					db
						.select({ hash: schema.pluginSource.hash })
						.from(schema.pluginSource)
						.where(eq(schema.pluginSource.hash, source.hash))
						.for("key share"),
				);
				const [inserted] = yield* insert;
				const [reused] = inserted ? [] : yield* reuse;
				const [reinserted] = inserted || reused ? [] : yield* insert;
				if (!inserted && !reused && !reinserted) {
					return yield* new DbError({
						message: `Plugin source ${source.hash} could not be stored`,
					});
				}
				const files = Object.entries(source.files);
				if (reused || files.length === 0) {
					return yield* Effect.void;
				}
				return yield* database
					.run((db) =>
						db
							.insert(schema.pluginSourceFile)
							.values(
								files.map(([path, contents]) => ({
									path,
									sourceHash: source.hash,
									contents: Buffer.from(contents),
								})),
							),
					)
					.pipe(Effect.asVoid);
			});

			/** The content hash of each of the user's active private plugins, by package ID. */
			const listPrivateContentHashesForUser = Effect.fn(
				"PluginRepository.listPrivateContentHashesForUser",
			)(function* (userId: string) {
				return yield* database.run((db) =>
					db
						.select({
							id: schema.plugin.id,
							packageId: schema.plugin.packageId,
							contentHash: schema.pluginRevision.contentHash,
						})
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(and(eq(schema.plugin.status, "active"), eq(schema.plugin.ownerId, userId))),
				);
			});

			const listSystemPublishers = Effect.fn("PluginRepository.listSystemPublishers")(function* () {
				const rows = yield* database.run((db) =>
					db
						.selectDistinct({
							publisher: sql<string>`split_part(${schema.plugin.packageId}, '/', 1)`,
						})
						.from(schema.plugin)
						.where(isNull(schema.plugin.ownerId)),
				);
				return rows.map(({ publisher }) => publisher);
			});
			/** Whether the user has an active or pending private plugin published under `publisher`. */
			const hasPrivatePlugins = Effect.fn("PluginRepository.hasPrivatePlugins")(function* (
				userId: string,
				publisher: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.where(
							and(
								eq(schema.plugin.ownerId, userId),
								ne(schema.plugin.status, "inactive"),
								sql`split_part(${schema.plugin.packageId}, '/', 1) = ${publisher}`,
							),
						)
						.limit(1),
				);
				return row !== undefined;
			});

			/** Deletes up to `limit` sources no revision references, skipping any a persist holds. */
			const deleteUnreferencedSources = Effect.fn("PluginRepository.deleteUnreferencedSources")(
				function* (limit: number) {
					const unreferenced = yield* database.run((db) =>
						db
							.select({ hash: schema.pluginSource.hash })
							.from(schema.pluginSource)
							.where(
								notExists(
									db
										.select({ id: schema.pluginRevision.id })
										.from(schema.pluginRevision)
										.where(eq(schema.pluginRevision.sourceHash, schema.pluginSource.hash)),
								),
							)
							.orderBy(asc(schema.pluginSource.hash))
							.limit(limit)
							.for("update", { skipLocked: true }),
					);
					const hashes = unreferenced.map(({ hash }) => hash);
					if (hashes.length === 0) {
						return hashes;
					}
					yield* database.run((db) =>
						db
							.delete(schema.pluginSourceFile)
							.where(inArray(schema.pluginSourceFile.sourceHash, hashes)),
					);
					yield* database.run((db) =>
						db.delete(schema.pluginSource).where(inArray(schema.pluginSource.hash, hashes)),
					);
					return hashes;
				},
			);

			/** A stored revision of `ownerId`'s private plugin: its source hash and the release it records. */
			const findOwnedRevision = Effect.fn("PluginRepository.findOwnedRevision")(function* (input: {
				readonly ownerId: string;
				readonly pluginId: string;
				readonly contentHash: string;
			}) {
				const [revision] = yield* database.run((db) =>
					db
						.select({
							packageId: schema.plugin.packageId,
							sourceHash: schema.pluginRevision.sourceHash,
							ryotRelease: sql<string>`${schema.pluginRevision.manifest} ->> 'ryotRelease'`,
						})
						.from(schema.pluginRevision)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginRevision.pluginId))
						.where(
							and(
								eq(schema.plugin.id, input.pluginId),
								eq(schema.plugin.ownerId, input.ownerId),
								eq(schema.pluginRevision.contentHash, input.contentHash),
							),
						)
						.limit(1),
				);
				return revision ?? null;
			});

			/**
			 * The active plugin with `packageId`: `ownerId`'s private one, or the system one when
			 * `ownerId` is null, with its active revision's source hash and client exports.
			 */
			const findActiveRevisionByPackageId = Effect.fn(
				"PluginRepository.findActiveRevisionByPackageId",
			)(function* (input: {
				readonly ownerId: null | string;
				readonly packageId: PluginPackageId;
			}) {
				const [revision] = yield* database.run((db) =>
					db
						.select({
							pluginId: schema.plugin.id,
							sourceHash: schema.pluginRevision.sourceHash,
							exports: sql<null | NonNullable<
								NonNullable<PluginManifest["client"]>["exports"]
							>>`${schema.pluginRevision.client} -> 'exports'`,
						})
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								eq(schema.plugin.status, "active"),
								eq(schema.plugin.packageId, input.packageId),
								input.ownerId === null
									? isNull(schema.plugin.ownerId)
									: eq(schema.plugin.ownerId, input.ownerId),
							),
						)
						.limit(1),
				);
				return revision ? { ...revision, exports: revision.exports ?? {} } : null;
			});

			const findActiveSource = Effect.fn("PluginRepository.findActiveSource")(function* (
				pluginId: string,
			) {
				const [revision] = yield* database.run((db) =>
					db
						.select({ sourceHash: schema.pluginRevision.sourceHash })
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(and(eq(schema.plugin.id, pluginId), eq(schema.plugin.status, "active")))
						.limit(1),
				);
				if (!revision) {
					return yield* new DbError({ message: `Plugin ${pluginId} has no active revision` });
				}
				return yield* loadSource(revision.sourceHash);
			});

			/**
			 * Active private plugins of accounts not being retired whose latest build is not of
			 * `release` and whose rebuild for it has not failed, leaving out turned-off installations
			 * and plugins with an activation waiting for approval.
			 */
			const listStaleBuiltPrivatePlugins = Effect.fn(
				"PluginRepository.listStaleBuiltPrivatePlugins",
			)(function* (release: string, after: null | string, limit: number) {
				return yield* database.run((db) =>
					db
						.select({
							id: schema.plugin.id,
							ownerId: schema.user.id,
							installationId: schema.pluginInstallation.id,
						})
						.from(schema.plugin)
						.innerJoin(schema.user, eq(schema.user.id, schema.plugin.ownerId))
						.innerJoin(
							schema.pluginInstallation,
							and(
								eq(schema.pluginInstallation.pluginId, schema.plugin.id),
								eq(schema.pluginInstallation.userId, schema.user.id),
							),
						)
						.where(
							and(
								after === null ? undefined : gt(schema.plugin.id, after),
								eq(schema.plugin.status, "active"),
								isNull(schema.user.retiringAt),
								isNull(schema.pluginInstallation.uninstalledAt),
								ne(schema.pluginInstallation.health, "incompatible"),
								sql`${schema.plugin.builtRelease} is distinct from ${release}`,
								sql`${schema.plugin.rebuildFailedRelease} is distinct from ${release}`,
								notExists(
									db
										.select({ id: schema.pluginPendingActivation.id })
										.from(schema.pluginPendingActivation)
										.where(eq(schema.pluginPendingActivation.pluginId, schema.plugin.id)),
								),
							),
						)
						.orderBy(asc(schema.plugin.id))
						.limit(limit),
				);
			});

			/** The release the active plugin's revision was built for. */
			const findBuiltRelease = Effect.fn("PluginRepository.findBuiltRelease")(function* (
				pluginId: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ builtRelease: schema.plugin.builtRelease })
						.from(schema.plugin)
						.where(and(eq(schema.plugin.id, pluginId), eq(schema.plugin.status, "active")))
						.limit(1),
				);
				return row?.builtRelease ?? null;
			});

			/** Records that rebuilding the plugin's active revision under `release` failed. */
			const recordRebuildFailure = Effect.fn("PluginRepository.recordRebuildFailure")(
				function* (input: {
					readonly release: string;
					readonly pluginId: string;
					readonly contentHash: string;
				}) {
					yield* database.run((db) =>
						db
							.update(schema.plugin)
							.set({ rebuildFailedRelease: input.release })
							.where(
								and(
									eq(schema.plugin.id, input.pluginId),
									eq(schema.plugin.status, "active"),
									inArray(
										schema.plugin.activeRevisionId,
										db
											.select({ id: schema.pluginRevision.id })
											.from(schema.pluginRevision)
											.where(
												and(
													eq(schema.pluginRevision.pluginId, input.pluginId),
													eq(schema.pluginRevision.contentHash, input.contentHash),
												),
											),
									),
								),
							),
					);
				},
			);

			const listCompiledPackageArtifacts = Effect.fn(
				"PluginRepository.listCompiledPackageArtifacts",
			)(function* (pluginId: string) {
				const [revision] = yield* database.run((db) =>
					db
						.select({
							id: schema.pluginRevision.id,
							packageId: schema.plugin.packageId,
							manifest: schema.pluginRevision.manifest,
							sourceHash: schema.pluginRevision.sourceHash,
							contentHash: schema.pluginRevision.contentHash,
							clientArtifactHash: schema.pluginRevision.clientArtifactHash,
						})
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(and(eq(schema.plugin.id, pluginId), eq(schema.plugin.status, "active")))
						.limit(1),
				);
				if (!revision) {
					return yield* new DbError({ message: `Plugin ${pluginId} has no active revision` });
				}
				const manifest = yield* decodeManifest(revision.id, revision.manifest, pluginId);
				const scriptRows = yield* database.run((db) =>
					db
						.select({
							slug: schema.sandboxScript.slug,
							javascript: schema.sandboxScript.compiledCode,
						})
						.from(schema.sandboxScript)
						.where(eq(schema.sandboxScript.pluginRevisionId, revision.id)),
				);
				const scriptsBySlug = new Map(scriptRows.map((script) => [script.slug, script]));
				const storedScripts = manifest.scripts.flatMap((script) =>
					storedPluginScripts(script).map(({ slug, operation }) => ({
						slug,
						operation,
						entry: script.entry,
					})),
				);
				if (
					scriptsBySlug.size !== scriptRows.length ||
					scriptRows.length !== storedScripts.length
				) {
					return yield* new DbError({
						message: `Plugin ${pluginId} has incomplete retained compiled scripts`,
					});
				}
				const compiledScripts = yield* Effect.forEach(
					storedScripts,
					({ slug, entry, operation }) => {
						const retained = scriptsBySlug.get(slug);
						if (!retained) {
							return Effect.fail(
								new DbError({ message: `Plugin ${pluginId} is missing compiled script ${slug}` }),
							);
						}
						return Effect.succeed({
							entry,
							javascript: retained.javascript,
							...(operation ? { operation } : {}),
						});
					},
				);

				const catalogs = yield* listRevisionCatalogs(revision.id);
				const source = yield* loadSource(revision.sourceHash);
				const normalizeRetainedArtifacts = (compiledClient?: PluginClientArtifact) =>
					normalizePluginSource(manifest, {
						source,
						catalogs,
						compiledScripts,
						manifest: revision.manifest,
						...(compiledClient ? { compiledClient } : {}),
					}).pipe(
						Effect.mapError(
							(error) =>
								new DbError({
									message: `Plugin ${pluginId} has invalid retained artifacts: ${error.issues.join("; ")}`,
								}),
						),
					);

				const compiledClient = revision.clientArtifactHash
					? yield* artifacts.loadClientArtifact(revision.clientArtifactHash)
					: undefined;
				const archivedClient =
					compiledClient && Schema.is(PluginClientArtifact)(compiledClient)
						? compiledClient
						: undefined;
				if (
					compiledClient &&
					(!archivedClient || archivedClient.packageId !== manifest.metadata.packageId)
				) {
					return yield* new DbError({
						message: "Retained client artifact package identity does not match the manifest",
					});
				}
				if (manifest.client && !compiledClient) {
					return yield* new DbError({
						message: `Plugin ${pluginId} is missing its retained compiled client artifact`,
					});
				}
				const normalized = yield* normalizeRetainedArtifacts(archivedClient);
				if (normalized.contentHash !== revision.contentHash) {
					return yield* new DbError({
						message: `Plugin ${pluginId} retained package hash does not match its artifacts`,
					});
				}
				const recordedManifest: unknown = revision.manifest;
				return {
					source,
					catalogs,
					compiledScripts,
					recordedManifest,
					...(archivedClient ? { compiledClient: archivedClient } : {}),
				};
			});
			const findRevisionClientArtifact = Effect.fn("PluginRepository.findRevisionClientArtifact")(
				function* (revisionId: string) {
					const [revision] = yield* database.run((db) =>
						db
							.select({
								packageId: schema.plugin.packageId,
								manifest: schema.pluginRevision.manifest,
								clientArtifactHash: schema.pluginRevision.clientArtifactHash,
							})
							.from(schema.pluginRevision)
							.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginRevision.pluginId))
							.where(eq(schema.pluginRevision.id, revisionId))
							.limit(1),
					);
					if (!revision?.clientArtifactHash) {
						return null;
					}
					const manifest = yield* decodeManifest(revisionId, revision.manifest, revision.packageId);
					if (!manifest.client) {
						return yield* new DbError({
							message: `Plugin ${revision.packageId} has a client artifact without a client manifest`,
						});
					}
					const artifact = yield* artifacts.loadClientArtifact(revision.clientArtifactHash);
					if (
						!("packageId" in artifact) ||
						!Schema.is(PluginClientArtifact)(artifact) ||
						!verifyPluginClientArtifact(manifest, artifact)
					) {
						return yield* new DbError({
							message: `Plugin ${revision.packageId} retained client artifact hash does not match its contents`,
						});
					}
					return artifact;
				},
			);
			const findActiveClientImports = Effect.fn("PluginRepository.findActiveClientImports")(
				function* (pluginId: string) {
					const [row] = yield* database.run((db) =>
						db
							.select({ imports: schema.clientArtifact.imports })
							.from(schema.plugin)
							.innerJoin(
								schema.pluginRevision,
								eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
							)
							.innerJoin(
								schema.clientArtifact,
								eq(schema.clientArtifact.hash, schema.pluginRevision.clientArtifactHash),
							)
							.where(eq(schema.plugin.id, pluginId))
							.limit(1),
					);
					return row?.imports ?? [];
				},
			);
			/** The revision a plugin's candidates are reviewed against: an uninstalled plugin's last one. */
			const findActiveRevisionId = Effect.fn("PluginRepository.findActiveRevisionId")(function* (
				pluginId: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ activeRevisionId: schema.plugin.activeRevisionId })
						.from(schema.plugin)
						.where(eq(schema.plugin.id, pluginId))
						.limit(1),
				);
				return row?.activeRevisionId ?? null;
			});
			/** A stored revision, active or not, with its scripts and its client artifact's imports. */
			const findRevision = Effect.fn("PluginRepository.findRevision")(function* (
				pluginRevisionId: string,
			) {
				const revision = yield* lookupRevision(pluginRevisionId);
				const [client] = yield* database.run((db) =>
					db
						.select({ imports: schema.clientArtifact.imports })
						.from(schema.pluginRevision)
						.innerJoin(
							schema.clientArtifact,
							eq(schema.clientArtifact.hash, schema.pluginRevision.clientArtifactHash),
						)
						.where(eq(schema.pluginRevision.id, pluginRevisionId))
						.limit(1),
				);
				return {
					scripts: revision.scripts,
					manifest: revision.manifest,
					imports: client?.imports ?? [],
					contentHash: revision.contentHash,
				};
			});
			const findActiveCatalogs = Effect.fn("PluginRepository.findActiveCatalogs")(function* (
				pluginId: string,
			) {
				const activeRevisionId = yield* findActiveRevisionId(pluginId);
				return activeRevisionId ? yield* listRevisionCatalogs(activeRevisionId) : {};
			});
			const countImpactRows = Effect.fn("PluginRepository.countImpactRows")(function* (
				rows: ImpactRows,
				condition: SQL | undefined,
				cap: number,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ affected: count() })
						.from(
							db
								.select({ id: rows.id })
								.from(rows.table)
								.where(and(rows.where, condition))
								.limit(cap)
								.as("affected_rows"),
						),
				);
				return row?.affected ?? 0;
			});
			const countInvalidValues = Effect.fn("PluginRepository.countInvalidValues")(function* (
				rows: SchemaPropertyRows,
				property: string,
				definition: AppPropertyDefinition<unknown>,
				cap: number,
			) {
				let invalid = 0;
				yield* scanInvalidPropertyValues(database, rows, property, definition, (ids) =>
					Effect.sync(() => {
						invalid += ids.length;
						return invalid < cap;
					}),
				);
				return Math.min(invalid, cap);
			});
			const countDroppedSettings = Effect.fn("PluginRepository.countDroppedSettings")(function* (
				pluginId: string,
				base: PluginManifest["userSettingsSchema"],
				next: PluginManifest["userSettingsSchema"],
			) {
				const rows = yield* database.run((db) =>
					db
						.select({ settings: schema.pluginInstallation.userSettings })
						.from(schema.pluginInstallation)
						.where(eq(schema.pluginInstallation.pluginId, pluginId)),
				);
				return rows.reduce(
					(dropped, { settings }) =>
						dropped +
						Object.keys(settings).length -
						Object.keys(retainedUserSettings(settings, base, next)).length,
					0,
				);
			});
			const countRows = Effect.fn("PluginRepository.countRows")(function* (from: SQL, cap: number) {
				const [row] = yield* database.run((db) =>
					db.execute<{ affected: number }>(
						sql`select count(*)::int as affected from (select 1 ${from} limit ${cap}) affected_rows`,
						"objects",
					),
				);
				return row?.affected ?? 0;
			});
			const hasRows = Effect.fn("PluginRepository.hasRows")(function* (from: SQL) {
				const [row] = yield* database.run((db) =>
					db.execute<{ found: boolean }>(sql`select exists (select 1 ${from}) as found`, "objects"),
				);
				return row?.found === true;
			});
			/**
			 * Counts the stored rows each impact rewrites or deletes when `next` replaces `base`, and the
			 * rows of other types each removed type's deletes take with them. Counting stops once the
			 * total passes `limit`; impacts that affect nothing are left out. `shared` answers whether
			 * the deletes would reach rows another plugin or the kernel owns, apart from collection
			 * memberships, without counting anything.
			 */
			const countDataImpact = Effect.fn("PluginRepository.countDataImpact")(function* (
				pluginId: string,
				impacts: ReadonlyArray<SchemaDataImpact>,
				manifests: { readonly base: PluginManifest; readonly next: PluginManifest },
				limit: number,
			) {
				const { base, next } = manifests;
				const removedTargets = impacts.flatMap((impact) =>
					impact.kind === "type-removed" ? [impact.target] : [],
				);
				const removed: RemovedTypes = {
					events: removedTargets.flatMap((target) => (target.type === "event" ? [target] : [])),
					entities: removedTargets.flatMap((target) =>
						target.type === "entity" ? [target.slug] : [],
					),
					relationships: removedTargets.flatMap((target) =>
						target.type === "relationship" ? [target.slug] : [],
					),
				};
				const cascading = removedTargets.flatMap((target) =>
					target.type === "entity" || target.type === "event"
						? [{ target, rows: cascadeRows(pluginId, target, removed) }]
						: [],
				);
				for (const { rows } of cascading) {
					for (const from of rows.shared) {
						if (yield* hasRows(from)) {
							return { shared: true as const };
						}
					}
				}
				const counted: Array<{
					readonly count: number;
					readonly impact: SchemaDataImpact | CascadeDataImpact;
				}> = [];
				const removedValues = new Map<string, number>();
				let total = 0;
				for (const impact of impacts) {
					if (total > limit) {
						break;
					}
					const cap = limit + 1 - total;
					let affected: number;
					if (impact.kind === "settings-dropped") {
						affected = Math.min(
							cap,
							yield* countDroppedSettings(
								pluginId,
								base.userSettingsSchema,
								next.userSettingsSchema,
							),
						);
					} else if (impact.kind === "type-removed") {
						affected = yield* countImpactRows(impactRows(pluginId, impact.target), undefined, cap);
					} else {
						const rows = impactPropertyRows(pluginId, impact.target);
						const key = impactKey(impact.target, impact.property);
						if (impact.kind === "property-removed") {
							affected = yield* countImpactRows(
								rows,
								sql`${rows.properties} ? ${impact.property}::text`,
								cap,
							);
						} else if (impact.kind === "default-backfilled") {
							affected = Math.min(
								cap,
								(removedValues.get(key) ?? 0) +
									(yield* countImpactRows(
										rows,
										sql`coalesce(${rows.properties} -> ${impact.property}::text, 'null'::jsonb) = 'null'::jsonb`,
										cap,
									)),
							);
						} else {
							const property = impactTargetDefinition(next, impact.target)?.propertiesSchema.fields[
								impact.property
							];
							affected =
								property === undefined
									? 0
									: yield* countInvalidValues(rows, impact.property, property, cap);
							removedValues.set(key, affected);
						}
					}
					total += affected;
					if (affected > 0) {
						counted.push({ impact, count: affected });
					}
					const cascade =
						impact.kind === "type-removed"
							? cascading.find(({ target }) => target === impact.target)
							: undefined;
					for (const [kind, from] of cascade?.rows.cascades ?? []) {
						if (total > limit) {
							break;
						}
						const linked = yield* countRows(from, limit + 1 - total);
						total += linked;
						if (cascade && linked > 0) {
							counted.push({ count: linked, impact: { kind, target: cascade.target } });
						}
					}
				}
				return { counted, shared: false as const };
			});
			const findRevisionClient = Effect.fn("PluginRepository.findRevisionClient")(function* (
				pluginId: string,
				contentHash: string,
			) {
				const [revision] = yield* database.run((db) =>
					db
						.select({
							ownerId: schema.plugin.ownerId,
							routes: sql<null | Readonly<
								Record<string, string>
							>>`${schema.pluginRevision.client} -> 'routes'`,
							clientEntities: sql<
								PluginRevisionClient["clientEntities"]
							>`${schema.pluginRevision.client} -> 'entities'`,
							assistantStarters: sql<
								PluginRevisionClient["assistantStarters"]
							>`${schema.pluginRevision.client} -> 'assistantStarters'`,
							capabilities: sql<null | NonNullable<
								PluginRevisionClient["capabilities"]
							>>`${schema.pluginRevision.client} -> 'capabilities'`,
						})
						.from(schema.pluginRevision)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginRevision.pluginId))
						.where(
							and(
								eq(schema.pluginRevision.pluginId, pluginId),
								eq(schema.pluginRevision.contentHash, contentHash),
							),
						)
						.limit(1),
				);
				return revision ?? null;
			});
			const findClientArtifactForSource = Effect.fn("PluginRepository.findClientArtifactForSource")(
				function* (input: { readonly pluginId: string; readonly contentHash: string }) {
					const [revision] = yield* database.run((db) =>
						db
							.select({ id: schema.pluginRevision.id })
							.from(schema.pluginRevision)
							.where(
								and(
									eq(schema.pluginRevision.pluginId, input.pluginId),
									eq(schema.pluginRevision.contentHash, input.contentHash),
								),
							)
							.limit(1),
					);
					return revision ? yield* findRevisionClientArtifact(revision.id) : null;
				},
			);

			const persistKernelScript = Effect.fn("PluginRepository.persistKernelScript")(function* (
				script: PersistedScript,
			) {
				yield* database.run((db) =>
					db
						.insert(schema.sandboxScript)
						.values({ ...script, pluginRevisionId: null })
						.onConflictDoNothing(),
				);
				const [existing] = yield* database.run((db) =>
					db
						.select()
						.from(schema.sandboxScript)
						.where(
							and(
								eq(schema.sandboxScript.slug, script.slug),
								eq(schema.sandboxScript.contentHash, script.contentHash),
								isNull(schema.sandboxScript.pluginRevisionId),
							),
						)
						.limit(1),
				);
				if (
					existing?.providerId !== null ||
					existing.name !== script.name ||
					existing.source !== script.source ||
					existing.compiledCode !== script.compiledCode ||
					existing.compiledFormat !== script.compiledFormat ||
					!jsonValueEquals(existing.metadata, script.metadata)
				) {
					return yield* new DbError({
						message: `Kernel script ${script.slug} conflicts with immutable stored data`,
					});
				}
				yield* database.run((db) =>
					db
						.insert(schema.kernelScript)
						.values({ slug: script.slug, scriptId: existing.id })
						.onConflictDoUpdate({
							set: { scriptId: existing.id },
							target: schema.kernelScript.slug,
						}),
				);
				return undefined;
			});

			/**
			 * Reserves a package ID for its owner with a `pending` plugin, or returns `null` when it is taken.
			 * The owner's inactive plugin of that ID is reused: one never activated becomes `pending`, and an
			 * uninstalled one stays inactive with its last revision, as reinstalling its archive leaves it.
			 */
			const reservePrivatePlugin = Effect.fn("PluginRepository.reservePrivatePlugin")(
				function* (input: { readonly ownerId: string; readonly packageId: PluginPackageId }) {
					yield* database.requireTransaction;
					const [reused] = yield* database.run((db) =>
						db
							.update(schema.plugin)
							.set({
								status: sql`case when ${schema.plugin.activeRevisionId} is null then 'pending' else ${schema.plugin.status} end`,
							})
							.where(
								and(
									eq(schema.plugin.ownerId, input.ownerId),
									eq(schema.plugin.status, "inactive"),
									eq(schema.plugin.packageId, input.packageId),
								),
							)
							.returning({ id: schema.plugin.id }),
					);
					if (reused) {
						return reused.id;
					}
					const [row] = yield* database.run((db) =>
						db
							.insert(schema.plugin)
							.values({ status: "pending", ownerId: input.ownerId, packageId: input.packageId })
							.onConflictDoNothing()
							.returning({ id: schema.plugin.id }),
					);
					return row?.id ?? null;
				},
			);

			/** Stores a revision without activating it, creating its plugin as `pending` when missing. */
			const persistRevision = Effect.fn("PluginRepository.persistRevision")(function* (
				plugin: NormalizedPlugin,
				identity: PluginPersistenceIdentity,
			) {
				yield* database.requireTransaction;
				const { packageId } = plugin.manifest.metadata;
				if (identity.pluginId) {
					const targetId = identity.pluginId;
					const [target] = yield* database.run((db) =>
						db
							.select(pluginPointerFields)
							.from(schema.plugin)
							.where(eq(schema.plugin.id, targetId))
							.limit(1),
					);
					if (!target || target.packageId !== packageId || target.ownerId !== identity.ownerId) {
						return yield* new DbError({
							message: "Plugin update package identity does not match its target",
						});
					}
				}
				const [inserted] = yield* database.run((db) =>
					db
						.insert(schema.plugin)
						.values({ packageId, status: "pending", ownerId: identity.ownerId })
						.onConflictDoNothing()
						.returning({ id: schema.plugin.id }),
				);
				const [persisted] = inserted
					? [inserted]
					: yield* database.run((db) =>
							db
								.select({ id: schema.plugin.id })
								.from(schema.plugin)
								.where(
									and(
										eq(schema.plugin.packageId, packageId),
										identity.pluginId ? eq(schema.plugin.id, identity.pluginId) : undefined,
										identity.ownerId === null
											? isNull(schema.plugin.ownerId)
											: eq(schema.plugin.ownerId, identity.ownerId),
									),
								)
								.limit(1),
						);
				if (!persisted) {
					return yield* new DbError({ message: `Plugin ${packageId} could not be persisted` });
				}
				const pluginId = persisted.id;
				const [existingRevision] = yield* database.run((db) =>
					db
						.select({
							id: schema.pluginRevision.id,
							manifest: schema.pluginRevision.manifest,
							clientArtifactHash: schema.pluginRevision.clientArtifactHash,
						})
						.from(schema.pluginRevision)
						.where(
							and(
								eq(schema.pluginRevision.pluginId, pluginId),
								eq(schema.pluginRevision.contentHash, plugin.contentHash),
							),
						)
						.limit(1),
				);
				if (
					existingRevision &&
					!jsonValueEquals(existingRevision.manifest, plugin.recordedManifest)
				) {
					return yield* new DbError({
						message: "Immutable plugin revision conflicts with stored manifest",
					});
				}
				const clientArtifactHash = plugin.compiledClient?.hash ?? null;
				if (existingRevision && existingRevision.clientArtifactHash !== clientArtifactHash) {
					return yield* new DbError({
						message: "Immutable plugin revision conflicts with stored client artifact",
					});
				}
				if (plugin.compiledClient) {
					if (!plugin.manifest.client) {
						return yield* new DbError({
							message: "Plugin client artifact has no client declaration",
						});
					}
					if (!verifyPluginClientArtifact(plugin.manifest, plugin.compiledClient)) {
						return yield* new DbError({
							message: "Plugin client artifact metadata hash does not match its contents",
						});
					}
					yield* artifacts.persistClientArtifact(plugin.compiledClient);
				}
				if (!existingRevision) {
					yield* persistSource(plugin.source);
				}
				const [insertedRevision] = existingRevision
					? []
					: yield* database.run((db) =>
							db
								.insert(schema.pluginRevision)
								.select((qb) =>
									qb
										.select({
											...pluginRevisionSections(sql`source.manifest`),
											id: sql`${generateId()}`.as("id"),
											pluginId: sql`${pluginId}`.as("plugin_id"),
											sourceHash: sql`${plugin.source.hash}`.as("source_hash"),
											contentHash: sql`${plugin.contentHash}`.as("content_hash"),
											clientArtifactHash: sql`${clientArtifactHash}`.as("client_artifact_hash"),
											sandboxAuthority:
												sql`${JSON.stringify(pluginSandboxAuthority(plugin.manifest))}::jsonb`.as(
													"sandbox_authority",
												),
											clientConfigSchema:
												sql`${JSON.stringify(redactPluginConfig(plugin.manifest.configSchema, {}).configSchema)}::jsonb`.as(
													"client_config_schema",
												),
										})
										.from(
											sql`(select ${JSON.stringify(plugin.recordedManifest)}::jsonb as manifest) as source`,
										),
								)
								.returning({ id: schema.pluginRevision.id }),
						);
				const revision = existingRevision ?? insertedRevision;
				if (!revision) {
					return yield* new DbError({ message: "Plugin revision could not be persisted" });
				}
				const pluginRevisionId = revision.id;
				if (insertedRevision) {
					yield* database.run((db) =>
						db
							.insert(schema.pluginRevisionCatalog)
							.values(
								Object.entries(plugin.catalogs).map(([locale, catalog]) => ({
									locale,
									catalog,
									pluginRevisionId,
								})),
							),
					);
					yield* definitions.writeRevisionDefinitions({
						pluginId,
						pluginRevisionId,
						definitions: yield* Effect.try({
							catch: (error) => new DbError({ message: String(error) }),
							try: () => revisionDefinitions(pluginId, plugin.manifest),
						}),
					});
				}
				const providerSlugs = plugin.manifest.providers.map(({ slug }) => slug);
				const providers =
					providerSlugs.length > 0
						? yield* database
								.run((db) =>
									db
										.insert(schema.sandboxProvider)
										.values(providerRows(pluginId, plugin.manifest.providers))
										.onConflictDoNothing({
											target: [schema.sandboxProvider.pluginId, schema.sandboxProvider.slug],
										}),
								)
								.pipe(
									Effect.andThen(
										database.run((db) =>
											db
												.select({
													id: schema.sandboxProvider.id,
													slug: schema.sandboxProvider.slug,
												})
												.from(schema.sandboxProvider)
												.where(
													and(
														eq(schema.sandboxProvider.pluginId, pluginId),
														inArray(schema.sandboxProvider.slug, providerSlugs),
													),
												),
										),
									),
								)
						: [];
				const providerIdBySlug = new Map(providers.map((provider) => [provider.slug, provider.id]));
				if (plugin.scripts.length > 0) {
					yield* Effect.forEach(
						plugin.scripts,
						(script) =>
							Effect.gen(function* () {
								const providerSlug =
									script.metadata.kind === "provider"
										? script.metadata.slug
										: script.metadata.kind === "operation" && script.metadata.providerSlug;
								const providerId = providerSlug ? providerIdBySlug.get(providerSlug) : undefined;
								if (providerSlug && !providerId) {
									return yield* new DbError({
										message: `Plugin ${packageId} is missing provider ${providerSlug}`,
									});
								}
								const [retained] = yield* database.run((db) =>
									db
										.select()
										.from(schema.sandboxScript)
										.where(
											and(
												eq(schema.sandboxScript.pluginRevisionId, pluginRevisionId),
												eq(schema.sandboxScript.slug, script.slug),
											),
										)
										.limit(1),
								);
								if (retained) {
									if (
										retained.contentHash !== script.contentHash ||
										retained.compiledCode !== script.compiledCode ||
										retained.compiledFormat !== script.compiledFormat ||
										retained.name !== script.name ||
										!jsonValueEquals(retained.metadata, script.metadata) ||
										retained.providerId !== (providerId ?? null)
									) {
										return yield* new DbError({
											message: "Immutable plugin revision conflicts with retained script",
										});
									}
								} else {
									yield* database.run((db) =>
										db
											.insert(schema.sandboxScript)
											.values({
												source: null,
												pluginRevisionId,
												slug: script.slug,
												name: script.name,
												metadata: script.metadata,
												providerId: providerId ?? null,
												contentHash: script.contentHash,
												compiledCode: script.compiledCode,
												compiledFormat: script.compiledFormat,
											}),
									);
								}
								return undefined;
							}),
						{ discard: true },
					);
				}
				return { pluginId, pluginRevisionId };
			});

			/** Makes a stored revision its plugin's active one and applies its provider names and information. */
			const activateRevision = Effect.fn("PluginRepository.activateRevision")(function* (input: {
				readonly pluginId: string;
				readonly pluginRevisionId: string;
			}) {
				yield* database.requireTransaction;
				const { pluginId, pluginRevisionId } = input;
				const [revision] = yield* database.run((db) =>
					db
						.select({
							providers: schema.pluginRevision.providers,
							ryotRelease: sql<string>`${schema.pluginRevision.manifest} ->> 'ryotRelease'`,
						})
						.from(schema.pluginRevision)
						.where(
							and(
								eq(schema.pluginRevision.id, pluginRevisionId),
								eq(schema.pluginRevision.pluginId, pluginId),
							),
						)
						.limit(1),
				);
				if (!revision) {
					return yield* new DbError({
						message: `Plugin revision ${pluginRevisionId} is not stored`,
					});
				}
				if (revision.providers.length > 0) {
					yield* database.run((db) =>
						db
							.insert(schema.sandboxProvider)
							.values(providerRows(pluginId, revision.providers))
							.onConflictDoUpdate({
								target: [schema.sandboxProvider.pluginId, schema.sandboxProvider.slug],
								set: {
									updatedAt: sql`now()`,
									name: sql`excluded.name`,
									information: sql`excluded.information`,
									rootEntitySchemaSlug: sql`excluded.root_entity_schema_slug`,
								},
							}),
					);
				}
				yield* database.run((db) =>
					db
						.update(schema.plugin)
						.set({
							status: "active",
							rebuildFailedRelease: null,
							builtRelease: revision.ryotRelease,
							activeRevisionId: pluginRevisionId,
							activationId: sql`case when ${schema.plugin.status} = 'inactive' then gen_random_uuid()::text else ${schema.plugin.activationId} end`,
							environmentConfigRevisionId: sql`case when ${schema.plugin.activeRevisionId} = ${pluginRevisionId} then ${schema.plugin.environmentConfigRevisionId} end`,
						})
						.where(eq(schema.plugin.id, pluginId)),
				);
				yield* database.run((db) =>
					db
						.update(schema.pluginRevision)
						.set({ activatedAt: sql`now()` })
						.where(
							and(
								eq(schema.pluginRevision.id, pluginRevisionId),
								isNull(schema.pluginRevision.activatedAt),
							),
						),
				);
				return undefined;
			});

			const persist = Effect.fn("PluginRepository.persist")(function* (
				plugin: NormalizedPlugin,
				identity: PluginPersistenceIdentity,
			) {
				const staged = yield* persistRevision(plugin, identity);
				yield* activateRevision(staged);
				return staged.pluginId;
			});

			const setEnvironmentConfigRevision = Effect.fn(
				"PluginRepository.setEnvironmentConfigRevision",
			)(function* (pluginId: string, configRevisionId: string) {
				yield* database.run((db) =>
					db
						.update(schema.plugin)
						.set({ environmentConfigRevisionId: configRevisionId })
						.where(eq(schema.plugin.id, pluginId)),
				);
			});

			const resolveEnvironmentConfig = Effect.fn("PluginRepository.resolveEnvironmentConfig")(
				function* (plugin: Pick<StoredPlugin, "id" | "manifest" | "packageId">) {
					const [row] = yield* database.run((db) =>
						db
							.select({ activeRevisionId: schema.plugin.activeRevisionId })
							.from(schema.plugin)
							.where(eq(schema.plugin.id, plugin.id))
							.limit(1),
					);
					if (!row?.activeRevisionId) {
						return yield* new DbError({
							message: `Plugin ${plugin.packageId} has no active revision`,
						});
					}
					const configRevisionId = yield* configs.resolveEnvironment({
						pluginId: plugin.id,
						pluginRevisionId: row.activeRevisionId,
						packageId: plugin.manifest.metadata.packageId,
					});
					yield* setEnvironmentConfigRevision(plugin.id, configRevisionId);
					yield* Effect.logInfo(
						`Resolved environment configuration ${configRevisionId} for plugin ${plugin.packageId}`,
					);
					return configRevisionId;
				},
			);

			const deactivate = Effect.fn("PluginRepository.deactivate")(function* (pluginId: string) {
				yield* database.run((db) =>
					db
						.update(schema.plugin)
						.set({ status: "inactive" })
						.where(eq(schema.plugin.id, pluginId)),
				);
			});
			const rotatePrivateActivation = Effect.fn("PluginRepository.rotatePrivateActivation")(
				function* (input: {
					readonly ownerId: string;
					readonly pluginId: string;
					readonly expectedActivationId: string;
				}) {
					yield* database.requireTransaction;
					yield* lockIngestionForUser(input.ownerId);
					yield* configs.lock(input.pluginId);
					const [updated] = yield* database.run((db) =>
						db
							.update(schema.plugin)
							.set({ activationId: sql`gen_random_uuid()::text` })
							.where(
								and(
									eq(schema.plugin.id, input.pluginId),
									eq(schema.plugin.ownerId, input.ownerId),
									eq(schema.plugin.status, "active"),
									eq(schema.plugin.activationId, input.expectedActivationId),
									sql`exists (select 1 from ${schema.pluginInstallation} where ${schema.pluginInstallation.pluginId} = ${schema.plugin.id} and ${schema.pluginInstallation.userId} = ${input.ownerId} and ${schema.pluginInstallation.isInitialized} = false and ${schema.pluginInstallation.health} = 'incompatible' and ${schema.pluginInstallation.uninstalledAt} is null)`,
								),
							)
							.returning({ activationId: schema.plugin.activationId }),
					);
					if (!updated) {
						return yield* new DbError({
							message: "Private plugin activation changed before initialization recovery",
						});
					}
					return updated.activationId;
				},
			);

			const deleteInactiveUnreferencedPlugins = Effect.fn(
				"PluginRepository.deleteInactiveUnreferencedPlugins",
			)(function* (limit: number) {
				return yield* database.run((db) => {
					const candidates = db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.where(
							and(
								isNotNull(schema.plugin.ownerId),
								eq(schema.plugin.status, "inactive"),
								notExists(
									db
										.select({ id: schema.pluginInstallation.id })
										.from(schema.pluginInstallation)
										.where(eq(schema.pluginInstallation.pluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.pluginPendingActivation.id })
										.from(schema.pluginPendingActivation)
										.where(eq(schema.pluginPendingActivation.pluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ pluginId: schema.pluginDraft.pluginId })
										.from(schema.pluginDraft)
										.where(eq(schema.pluginDraft.pluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.entity.id })
										.from(schema.entity)
										.where(eq(schema.entity.entitySchemaPluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.event.id })
										.from(schema.event)
										.where(eq(schema.event.eventSchemaPluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.relationship.id })
										.from(schema.relationship)
										.where(eq(schema.relationship.relationshipSchemaPluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.scriptRun.id })
										.from(schema.scriptRun)
										.where(
											and(
												eq(schema.scriptRun.pluginId, schema.plugin.id),
												eq(schema.scriptRun.kind, "after-hook"),
											),
										),
								),
								notExists(
									db
										.select({ id: schema.notificationSubscription.id })
										.from(schema.notificationSubscription)
										.where(
											eq(schema.notificationSubscription.signalSchemaPluginId, schema.plugin.id),
										),
								),
								notExists(
									db
										.select({ executionId: schema.sandboxWorkflowReference.executionId })
										.from(schema.sandboxWorkflowReference)
										.innerJoin(
											schema.sandboxScript,
											eq(schema.sandboxWorkflowReference.scriptId, schema.sandboxScript.id),
										)
										.innerJoin(
											schema.pluginRevision,
											eq(schema.sandboxScript.pluginRevisionId, schema.pluginRevision.id),
										)
										.where(eq(schema.pluginRevision.pluginId, schema.plugin.id)),
								),
								notExists(
									db
										.select({ id: schema.entity.id })
										.from(schema.entity)
										.innerJoin(
											schema.sandboxProvider,
											eq(schema.entity.providerId, schema.sandboxProvider.id),
										)
										.where(eq(schema.sandboxProvider.pluginId, schema.plugin.id)),
								),
								// Deleting the plugin deletes its requests, so it waits for their waiters to hear they settled.
								notExists(
									db
										.select({ id: schema.entityEnrichmentRequest.id })
										.from(schema.entityEnrichmentRequest)
										.innerJoin(
											schema.sandboxProvider,
											eq(schema.entityEnrichmentRequest.providerId, schema.sandboxProvider.id),
										)
										.where(
											and(
												eq(schema.sandboxProvider.pluginId, schema.plugin.id),
												inArray(schema.entityEnrichmentRequest.state, [
													"queued",
													"running",
													"retrying",
												]),
											),
										),
								),
							),
						)
						.orderBy(asc(schema.plugin.id))
						.limit(limit);
					return db
						.delete(schema.plugin)
						.where(inArray(schema.plugin.id, candidates))
						.returning({ id: schema.plugin.id });
				});
			});

			/**
			 * Deletes up to `limit` revisions that were never activated and that no plugin, pending
			 * activation, workspace build, installation configuration, script run or workflow still uses.
			 */
			const deleteUnretainedRevisions = Effect.fn("PluginRepository.deleteUnretainedRevisions")(
				function* (limit: number) {
					const rows = yield* database.run((db) =>
						db.execute<{ readonly id: string }>(
							sql`with candidates as (
					select r.id from plugin_revision r
					where r.activated_at is null
					and not exists (select 1 from plugin p where p.active_revision_id = r.id)
					and not exists (select 1 from plugin_pending_activation a where r.id in (a.revision_id, a.base_revision_id))
					and not exists (select 1 from plugin_draft w where w.built_revision_id = r.id)
					and not exists (select 1 from plugin_installation i join plugin_config_revision c on c.id = i.active_config_revision_id where c.plugin_revision_id = r.id)
					and not exists (select 1 from script_run s where s.plugin_revision_id = r.id)
					and not exists (select 1 from sandbox_workflow_reference w join sandbox_script s on s.id = w.script_id where s.plugin_revision_id = r.id)
					order by r.id
					limit ${limit}
				) delete from plugin_revision where id in (select id from candidates) returning id`,
							"objects",
						),
					);
					return rows.map(({ id }) => id);
				},
			);

			const deleteUnreferencedScripts = Effect.fn("PluginRepository.deleteUnreferencedScripts")(
				function* (liveContentHashes: ReadonlySet<string>, input: { now: Date; limit: number }) {
					return yield* database.run((db) => {
						const executionReference = retainedScriptExecution(input.now);
						const candidates = db
							.select({ id: schema.sandboxScript.id })
							.from(schema.sandboxScript)
							.where(
								and(
									liveContentHashes.size > 0
										? notInArray(schema.sandboxScript.contentHash, [...liveContentHashes])
										: undefined,
									not(executionReference),
									notExists(
										db
											.select({ slug: schema.kernelScript.slug })
											.from(schema.kernelScript)
											.where(eq(schema.kernelScript.scriptId, schema.sandboxScript.id)),
									),
									notExists(
										db
											.select({ id: schema.plugin.id })
											.from(schema.plugin)
											.where(
												and(
													eq(schema.plugin.activeRevisionId, schema.sandboxScript.pluginRevisionId),
													eq(schema.plugin.status, "active"),
												),
											),
									),
									not(pendingRevisionScript),
									not(workspaceBuiltScript),
								),
							)
							.orderBy(asc(schema.sandboxScript.id))
							.limit(input.limit);
						return db
							.delete(schema.sandboxScript)
							.where(inArray(schema.sandboxScript.id, candidates))
							.returning({
								id: schema.sandboxScript.id,
								contentHash: schema.sandboxScript.contentHash,
							});
					});
				},
			);

			const listPersistedLivenessContentHashes = Effect.fn(
				"PluginRepository.listPersistedLivenessContentHashes",
			)(function* (now: Date) {
				const rows = yield* database.run((db) =>
					db
						.select({ contentHash: schema.sandboxScript.contentHash })
						.from(schema.sandboxScript)
						.where(
							or(
								exists(
									db
										.select({ slug: schema.kernelScript.slug })
										.from(schema.kernelScript)
										.where(eq(schema.kernelScript.scriptId, schema.sandboxScript.id)),
								),
								retainedScriptExecution(now),
								exists(
									db
										.select({ id: schema.plugin.id })
										.from(schema.plugin)
										.where(
											and(
												eq(schema.plugin.activeRevisionId, schema.sandboxScript.pluginRevisionId),
												eq(schema.plugin.status, "active"),
											),
										),
								),
								pendingRevisionScript,
								workspaceBuiltScript,
							),
						),
				);
				return rows.map(({ contentHash }) => contentHash);
			});

			return {
				persist,
				deactivate,
				loadSource,
				findRevision,
				lockIngestion,
				persistRevision,
				countDataImpact,
				loadClientSource,
				activateRevision,
				findKernelScript,
				isActiveRevision,
				tryLockIngestion,
				findActiveSource,
				findBuiltRelease,
				findByContentHash,
				hasPrivatePlugins,
				findOwnedRevision,
				listPrivateForUser,
				findRevisionClient,
				findActiveCatalogs,
				persistKernelScript,
				hasEntityReferences,
				listRevisionCatalogs,
				reservePrivatePlugin,
				listSystemPublishers,
				findActiveRevisionId,
				recordRebuildFailure,
				lockIngestionForUser,
				listPrivatePluginIds,
				resolveProviderBySlugs,
				findPrivateByIdForUser,
				findActiveClientImports,
				rotatePrivateActivation,
				listActiveSystemPlugins,
				hasDefinitionReferences,
				findPrivateTargetForUser,
				resolveEnvironmentConfig,
				listActiveHttpRateLimits,
				hasIntegrationReferences,
				deleteUnreferencedSources,
				findUninstalledActivation,
				deleteUnreferencedScripts,
				deleteUnretainedRevisions,
				hasLiveWorkflowReferences,
				findActiveSystemPluginById,
				listPortablePluginMetadata,
				findActiveRetainedManifest,
				findRevisionClientArtifact,
				findClientArtifactForSource,
				listStaleBuiltPrivatePlugins,
				listUnreadablePrivateForUser,
				listCompiledPackageArtifacts,
				setEnvironmentConfigRevision,
				hasValidatedSystemDefinitions,
				findPrivateByPackageIdForUser,
				findActiveRevisionByPackageId,
				findTestSupportOperationResult,
				listPrivateContentHashesForUser,
				recordSystemDefinitionValidation,
				findActiveSystemPluginByPackageId,
				findReferencedRemovedDeclarations,
				deleteInactiveUnreferencedPlugins,
				listPersistedLivenessContentHashes,
				validateConfigurationKeys: configs.validateKeys,
				// Ordered by `plugin.id` so the per-plugin advisory locks match `lockCatalog`.
				resolveEnvironmentConfigs: Effect.fn("PluginRepository.resolveEnvironmentConfigs")(
					function* () {
						for (const plugin of yield* listActiveSystemPlugins()) {
							yield* resolveEnvironmentConfig(plugin);
						}
					},
				),
				pruneRevisionArtifacts: Effect.fn("PluginRepository.pruneRevisionArtifacts")(
					function* (input: { now: Date; limit: number; retryWindowDays: number }) {
						yield* database.run((db) =>
							db.execute(sql`with candidates as (
					select i.id from plugin_installation i where i.uninstalled_at <= ${input.now} - ${input.retryWindowDays} * interval '24 hours'
					and not exists (select 1 from sandbox_workflow_reference w where w.plugin_installation_id = i.id)
					and not exists (select 1 from script_run r join plugin_config_revision c on c.id = r.plugin_config_revision_id where c.plugin_installation_id = i.id and (r.status in ('queued', 'running') or r.artifacts_expire_at > ${input.now}))
					limit ${input.limit}
				) delete from plugin_installation where id in (select id from candidates)`),
						);
						yield* database.run((db) =>
							db.execute(sql`with candidates as (
					select c.id from plugin_config_revision c
					where c.encrypted_payload is not null
					and not exists (select 1 from plugin_installation i where i.active_config_revision_id = c.id and i.uninstalled_at is null)
					and c.owner_user_id is not null
					and not exists (select 1 from script_run r where r.plugin_config_revision_id = c.id and (r.status in ('queued', 'running') or r.artifacts_expire_at > ${input.now}))
					and not exists (select 1 from sandbox_workflow_reference w join sandbox_script s on s.id = w.script_id join plugin_revision r on r.id = s.plugin_revision_id where w.plugin_installation_id = c.plugin_installation_id or r.plugin_id = (select plugin_id from plugin_revision where id = c.plugin_revision_id))
					limit ${input.limit}
				) update plugin_config_revision set encrypted_payload = null, payload_pruned_at = ${input.now} where id in (select id from candidates)`),
						);
					},
				),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.mergeAll(
				PluginConfigRevisions.layer,
				DefinitionRepository.layer,
				ClientArtifactsRepository.layer,
			),
		),
	);
}
