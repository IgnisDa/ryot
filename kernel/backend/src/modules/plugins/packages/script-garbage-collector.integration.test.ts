import { expect } from "bun:test";

import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, inArray, sql } from "drizzle-orm";
import { Context, Deferred, Effect, Fiber, Layer, Redacted } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { PluginPendingActivationRepository } from "#modules/plugins/activations/repository";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { PluginConfigRevisions } from "#modules/plugins/configuration/revisions";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { lockPluginIngestionShared } from "#modules/plugins/packages/ingestion-fence";
import { PluginRepository } from "#modules/plugins/packages/repository";
import {
	installRevisionPackage,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { recordedAsBuilt } from "#modules/plugins/source.test-support";
import { PluginWorkspaceRepository } from "#modules/plugins/workspaces/repository";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { IsolatedDatabase, isolatedDatabaseLayer } from "#testing/isolated-database";

import { ScriptGarbageCollector } from "./script-garbage-collector";

const scheduledCollection = { limit: 500, scheduled: true, now: new Date(0) };

const collectorRepositories = Layer.mergeAll(
	ClientArtifactsRepository.layer,
	PluginPendingActivationRepository.layer,
	DefinitionRepository.layer,
	PluginConfigEncryptionKey.layer,
	PluginConfigRevisions.layer,
	PluginInstallationRepository.layer,
	SandboxWorkflowReferenceRepository.layer,
	PluginWorkspaceRepository.layer,
);
const collectorDatabaseLayer = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(tables.user).values({ id: "owner", name: "Owner", email: "owner@example.test" }),
		);
	}),
).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			collectorRepositories,
			PluginRepository.layer.pipe(Layer.provide(collectorRepositories)),
		).pipe(Layer.provideMerge(isolatedDatabaseLayer("script_gc"))),
	),
	Layer.provide(makeConfigProviderLayer()),
);
const realCollectorLayer = ScriptGarbageCollector.layer.pipe(
	Layer.provideMerge(collectorDatabaseLayer),
	Layer.provide(makeAppConfigLayer()),
);

const installCollectorPackage = Effect.fn("test.installCollectorPackage")(function* (slug: string) {
	const session = yield* DatabaseSession;
	const installed = yield* installRevisionPackage(revisionPackage(slug));
	const [script] = yield* session.run((db) =>
		db
			.select()
			.from(tables.sandboxScript)
			.where(eq(tables.sandboxScript.pluginRevisionId, installed.revisionId))
			.limit(1),
	);
	assert(script !== undefined);
	return { script, installed };
});

/** Stores the plugin's next candidate revision without activating it. */
const stageCandidate = Effect.fn("test.stageCandidate")(function* (
	pluginId: string,
	candidate: ReturnType<typeof revisionPackage>,
) {
	const session = yield* DatabaseSession;
	const repository = yield* PluginRepository;
	return yield* session.transaction(
		repository
			.lockIngestion()
			.pipe(
				Effect.andThen(
					repository.persistRevision(recordedAsBuilt(candidate), {
						pluginId,
						scope: "user",
						ownerId: "owner",
					}),
				),
			),
	);
});

/** Each stored revision among `revisionIds` with how many scripts, entity schemas and catalogs it keeps. */
const storedRevisions = (revisionIds: ReadonlyArray<string>) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{
				readonly id: string;
				readonly scripts: number;
				readonly catalogs: number;
				readonly entitySchemas: number;
			}>(
				sql`select r.id,
					(select count(*)::int from sandbox_script s where s.plugin_revision_id = r.id) as scripts,
					(select count(*)::int from plugin_revision_catalog c where c.plugin_revision_id = r.id) as catalogs,
					(select count(*)::int from definition_entity_schema d where d.plugin_revision_id = r.id) as "entitySchemas"
					from plugin_revision r
					where r.id in (${sql.join(
						revisionIds.map((id) => sql`${id}`),
						sql`, `,
					)})
					order by r.id`,
				"objects",
			),
		),
	);

const storedRevisionIds = (revisionIds: ReadonlyArray<string>) =>
	Effect.map(storedRevisions(revisionIds), (rows) => rows.map(({ id }) => id));

const sorted = (ids: ReadonlyArray<string>) => sortBy(ids, (id) => id);

const workspaceTree = { "manifest/plugin.ts": new TextEncoder().encode("export default {};\n") };

const orphanSource = { hash: "f".repeat(64), path: "manifest/plugin.ts" };

const storedSourceHashes = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const sources = yield* session.run((db) =>
		db.select({ hash: tables.pluginSource.hash }).from(tables.pluginSource),
	);
	const files = yield* session.run((db) =>
		db
			.select({ hash: tables.pluginSourceFile.sourceHash })
			.from(tables.pluginSourceFile)
			.where(inArray(tables.pluginSourceFile.sourceHash, [orphanSource.hash])),
	);
	return { files: files.map(({ hash }) => hash), sources: sources.map(({ hash }) => hash) };
});

layer(realCollectorLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"deletes unreferenced plugin sources, skipping one a persist holds",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const collector = yield* ScriptGarbageCollector;
				yield* installCollectorPackage("gc-source");
				const [referenced] = (yield* storedSourceHashes).sources;
				assert(referenced !== undefined);
				yield* session.run((db) =>
					db.insert(tables.pluginSource).values({ hash: orphanSource.hash }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.pluginSourceFile)
						.values({
							path: orphanSource.path,
							sourceHash: orphanSource.hash,
							contents: Buffer.from("export default {};\n"),
						}),
				);
				const { url } = yield* IsolatedDatabase;
				const persist = Context.get(
					yield* Layer.build(
						DatabaseSession.layer.pipe(
							Layer.provide(makeAppConfigLayer({ database: { url: Redacted.make(url) } })),
							Layer.fresh,
						),
					),
					DatabaseSession,
				);
				const held = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const holder = yield* Effect.forkChild(
					persist.transaction(
						Effect.gen(function* () {
							yield* persist.run((db) =>
								db
									.select({ hash: tables.pluginSource.hash })
									.from(tables.pluginSource)
									.where(eq(tables.pluginSource.hash, orphanSource.hash))
									.for("key share"),
							);
							yield* Deferred.succeed(held, undefined);
							yield* Deferred.await(release);
						}),
					),
				);
				yield* Deferred.await(held);
				yield* collector.collect().pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
				const retained = yield* storedSourceHashes;
				expect(retained.files).toEqual([orphanSource.hash]);
				expect(new Set(retained.sources)).toEqual(new Set([referenced, orphanSource.hash]));
				yield* Fiber.join(holder);
				yield* collector.collect();
				expect(yield* storedSourceHashes).toEqual({ files: [], sources: [referenced] });
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"collects inactive unreferenced rows in an idle scheduled collection",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* PluginRepository;
				const { script, installed } = yield* installCollectorPackage("gc-idle");
				yield* repository.deactivate(installed.pluginId);
				const collector = yield* ScriptGarbageCollector;
				const result = yield* collector.collect(scheduledCollection);
				expect(result.removedCount).toBeGreaterThan(0);
				expect(
					yield* session.run((db) =>
						db.select().from(tables.sandboxScript).where(eq(tables.sandboxScript.id, script.id)),
					),
				).toEqual([]);
				expect(yield* collector.collect(scheduledCollection)).toEqual({ removedCount: 0 });
			}),
		testTimeout,
	);

	test.effect(
		"keeps a pending activation's plugin and staged scripts until the activation goes away",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* PluginRepository;
				const pending = yield* PluginPendingActivationRepository;
				const collector = yield* ScriptGarbageCollector;
				const initial = revisionPackage("gc-pending");
				const installed = yield* installRevisionPackage(initial, UserId.make("owner"));
				const candidate = revisionPackage(
					"gc-pending",
					"v2",
					undefined,
					initial.manifest.metadata.packageId,
				);
				const staged = yield* session.transaction(
					repository
						.lockIngestion()
						.pipe(
							Effect.andThen(
								repository.persistRevision(recordedAsBuilt(candidate), {
									scope: "user",
									ownerId: "owner",
									pluginId: installed.pluginId,
								}),
							),
						),
				);
				yield* session.run((db) =>
					db
						.delete(tables.pluginInstallation)
						.where(eq(tables.pluginInstallation.id, installed.installation.id)),
				);
				yield* pending.upsert({
					source: "push",
					ownerUserId: "owner",
					pluginId: staged.pluginId,
					revisionId: staged.pluginRevisionId,
					baseRevisionId: installed.revisionId,
					review: {
						impact: [],
						changes: [],
						catalogs: {},
						baseCatalogs: {},
						metadata: candidate.manifest.metadata,
					},
				});
				yield* repository.deactivate(installed.pluginId);
				const scriptRevisions = session.run((db) =>
					db
						.selectDistinct({ revisionId: tables.sandboxScript.pluginRevisionId })
						.from(tables.sandboxScript)
						.where(
							inArray(tables.sandboxScript.pluginRevisionId, [
								installed.revisionId,
								staged.pluginRevisionId,
							]),
						),
				);
				const storedPlugins = session.run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(eq(tables.plugin.id, installed.pluginId)),
				);
				yield* collector.collect(scheduledCollection);
				expect(yield* scriptRevisions).toEqual([{ revisionId: staged.pluginRevisionId }]);
				expect(yield* storedPlugins).toEqual([{ id: installed.pluginId }]);
				yield* pending.deleteForPlugin(installed.pluginId);
				yield* collector.collect(scheduledCollection);
				expect(yield* scriptRevisions).toEqual([]);
				expect(yield* storedPlugins).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"collects never-activated revisions with their rows, keeping ones that were active",
		() =>
			Effect.gen(function* () {
				const repository = yield* PluginRepository;
				const session = yield* DatabaseSession;
				const collector = yield* ScriptGarbageCollector;
				const packageId = testPluginPackageId();
				const installed = yield* installRevisionPackage(
					revisionPackage("gc-unretained", "v1", undefined, packageId),
					UserId.make("owner"),
				);
				const unretained = yield* stageCandidate(
					installed.pluginId,
					revisionPackage("gc-unretained", "v2", undefined, packageId),
				);
				const replacement = yield* stageCandidate(
					installed.pluginId,
					revisionPackage("gc-unretained", "v3", undefined, packageId),
				);
				yield* session.transaction(repository.activateRevision(replacement));
				const [staged] = yield* storedRevisions([unretained.pluginRevisionId]);
				assert(staged);
				expect(staged.scripts).toBeGreaterThan(0);
				expect(staged.catalogs).toBeGreaterThan(0);
				expect(staged.entitySchemas).toBeGreaterThan(0);

				yield* collector.collect(scheduledCollection);
				expect(
					yield* storedRevisionIds([
						installed.revisionId,
						unretained.pluginRevisionId,
						replacement.pluginRevisionId,
					]),
				).toEqual(sorted([installed.revisionId, replacement.pluginRevisionId]));
				expect(
					yield* session.run((db) =>
						db
							.select({ id: tables.sandboxScript.id })
							.from(tables.sandboxScript)
							.where(eq(tables.sandboxScript.pluginRevisionId, unretained.pluginRevisionId)),
					),
				).toEqual([]);
				expect(
					yield* session.run((db) =>
						db
							.select({ id: tables.definitionEntitySchema.id })
							.from(tables.definitionEntitySchema)
							.where(
								eq(tables.definitionEntitySchema.pluginRevisionId, unretained.pluginRevisionId),
							),
					),
				).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"keeps pending and workspace-built revisions until they are declined or superseded",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const pending = yield* PluginPendingActivationRepository;
				const workspaces = yield* PluginWorkspaceRepository;
				const collector = yield* ScriptGarbageCollector;
				const packageId = testPluginPackageId();
				const installed = yield* installRevisionPackage(
					revisionPackage("gc-draft", "v1", undefined, packageId),
					UserId.make("owner"),
				);
				const candidatePackage = revisionPackage("gc-draft", "v2", undefined, packageId);
				const candidate = yield* stageCandidate(installed.pluginId, candidatePackage);
				yield* pending.upsert({
					source: "push",
					ownerUserId: "owner",
					pluginId: installed.pluginId,
					baseRevisionId: installed.revisionId,
					revisionId: candidate.pluginRevisionId,
					review: {
						impact: [],
						changes: [],
						catalogs: {},
						baseCatalogs: {},
						metadata: candidatePackage.manifest.metadata,
					},
				});
				const draft = yield* stageCandidate(
					installed.pluginId,
					revisionPackage("gc-draft", "v3", undefined, packageId),
				);
				yield* session.transaction(
					Effect.gen(function* () {
						yield* workspaces.create({
							origin: "assistant",
							tree: workspaceTree,
							ownerUserId: "owner",
							pluginId: installed.pluginId,
						});
						yield* workspaces.recordBuild({
							draftRevision: 1,
							pluginId: installed.pluginId,
							build: { status: "built", diagnostics: [], revisionId: draft.pluginRevisionId },
						});
					}),
				);
				const kept = [installed.revisionId, candidate.pluginRevisionId, draft.pluginRevisionId];

				yield* collector.collect(scheduledCollection);
				const retained = yield* storedRevisions(kept);
				expect(retained.map(({ id }) => id)).toEqual(sorted(kept));
				expect(
					retained
						.filter(({ id }) => id !== installed.revisionId)
						.every(({ scripts }) => scripts > 0),
				).toBe(true);

				yield* pending.deleteForPlugin(installed.pluginId);
				const next = yield* stageCandidate(
					installed.pluginId,
					revisionPackage("gc-draft", "v4", undefined, packageId),
				);
				yield* session.transaction(
					Effect.gen(function* () {
						yield* workspaces.writeTree({
							origin: "assistant",
							tree: workspaceTree,
							expectedDraftRevision: 1,
							pluginId: installed.pluginId,
						});
						yield* workspaces.recordBuild({
							draftRevision: 2,
							pluginId: installed.pluginId,
							build: { status: "built", diagnostics: [], revisionId: next.pluginRevisionId },
						});
					}),
				);
				yield* collector.collect(scheduledCollection);
				expect(yield* storedRevisionIds([...kept, next.pluginRevisionId])).toEqual(
					sorted([installed.revisionId, next.pluginRevisionId]),
				);
			}),
		testTimeout,
	);

	test.effect(
		"keeps an inactive plugin while it has a workspace",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* PluginRepository;
				const workspaces = yield* PluginWorkspaceRepository;
				const collector = yield* ScriptGarbageCollector;
				const pluginId = yield* session.transaction(
					Effect.gen(function* () {
						const reserved = yield* repository.reservePrivatePlugin({
							ownerId: "owner",
							packageId: testPluginPackageId(),
						});
						assert(reserved !== null);
						yield* workspaces.create({
							origin: "user",
							pluginId: reserved,
							tree: workspaceTree,
							ownerUserId: "owner",
						});
						return reserved;
					}),
				);
				yield* repository.deactivate(pluginId);
				const storedPlugins = session.run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(eq(tables.plugin.id, pluginId)),
				);
				yield* collector.collect(scheduledCollection);
				expect(yield* storedPlugins).toEqual([{ id: pluginId }]);

				yield* workspaces.remove(pluginId);
				yield* collector.collect(scheduledCollection);
				expect(yield* storedPlugins).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"defers for suspension pins while explicit collection preserves their scripts",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* SandboxWorkflowReferenceRepository;
				const repository = yield* PluginRepository;
				const collector = yield* ScriptGarbageCollector;
				const { script, installed } = yield* installCollectorPackage("gc-suspension");
				yield* session.transaction(
					Effect.gen(function* () {
						yield* references.lockIngestionShared([]);
						yield* references.registerInTransaction({
							pluginId: installed.pluginId,
							contentHash: script.contentHash,
							executionId: "suspended-gc-workflow",
							scriptId: SandboxScriptId.make(script.id),
						});
					}),
				);
				yield* repository.deactivate(installed.pluginId);
				expect(yield* collector.collect(scheduledCollection)).toEqual({ removedCount: 0 });
				yield* collector.collect();
				expect(
					yield* session.run((db) =>
						db
							.select({ id: tables.sandboxScript.id })
							.from(tables.sandboxScript)
							.where(eq(tables.sandboxScript.id, script.id)),
					),
				).toEqual([{ id: script.id }]);
				yield* references.release("suspended-gc-workflow");
				yield* collector.collect(scheduledCollection);
				expect(
					yield* session.run((db) =>
						db.select().from(tables.sandboxScript).where(eq(tables.sandboxScript.id, script.id)),
					),
				).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"defers without waiting behind a busy ingestion fence and retries after release",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* PluginRepository;
				const { script, installed } = yield* installCollectorPackage("gc-fence");
				yield* repository.deactivate(installed.pluginId);
				const collector = yield* ScriptGarbageCollector;
				const { url } = yield* IsolatedDatabase;
				const admin = Context.get(
					yield* Layer.build(
						DatabaseSession.layer.pipe(
							Layer.provide(makeAppConfigLayer({ database: { url: Redacted.make(url) } })),
							Layer.fresh,
						),
					),
					DatabaseSession,
				);
				const held = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const holder = yield* Effect.forkChild(
					admin.transaction(
						Effect.gen(function* () {
							yield* lockPluginIngestionShared(admin, []);
							yield* Deferred.succeed(held, undefined);
							yield* Deferred.await(release);
						}),
					),
				);
				yield* Deferred.await(held);
				const result = yield* collector
					.collect(scheduledCollection)
					.pipe(Effect.timeout("2 seconds"), Effect.ensuring(Deferred.succeed(release, undefined)));
				expect(result).toEqual({ removedCount: 0 });
				expect(
					yield* session.run((db) =>
						db
							.select({ id: tables.sandboxScript.id })
							.from(tables.sandboxScript)
							.where(eq(tables.sandboxScript.id, script.id)),
					),
				).toEqual([{ id: script.id }]);
				yield* Fiber.join(holder);
				expect((yield* collector.collect(scheduledCollection)).removedCount).toBeGreaterThan(0);
				expect(
					yield* session.run((db) =>
						db.select().from(tables.sandboxScript).where(eq(tables.sandboxScript.id, script.id)),
					),
				).toEqual([]);
			}).pipe(Effect.scoped),
		testTimeout,
	);
});
