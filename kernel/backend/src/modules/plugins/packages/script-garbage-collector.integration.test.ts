import { expect } from "bun:test";

import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, inArray } from "drizzle-orm";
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
