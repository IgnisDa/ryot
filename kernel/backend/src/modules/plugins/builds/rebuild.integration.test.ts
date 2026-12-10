import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginConflictError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { pluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq } from "drizzle-orm";
import { Effect, Layer, Ref, Stream } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";

import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginSavedViewReferences } from "../catalog/saved-view-references";
import { PluginInstallationLifecycleDispatcher } from "../installations/job";
import type { PluginInstallationRepository } from "../installations/repository";
import { PluginInstallationService } from "../installations/service";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { PluginIngestionRetirement } from "../packages/ingestion-retirement";
import { archiveSource, normalizePluginPackage, normalizePluginSource } from "../packages/pipeline";
import type { PluginRepository } from "../packages/repository";
import { PluginRevisionActivation } from "../packages/revision-activation";
import { installRevisionPackage, revisionDatabaseLayer } from "../packages/revision.test-support";
import { SystemPlugins } from "../packages/system";
import type { BuiltPluginPackage } from "../packages/types";
import { recordedAsBuilt, withCatalogs } from "../source.test-support";
import { PluginSourceBuilder } from "./builder";
import { pluginNeedsUpdate, queuePluginRevisionRebuild } from "./rebuild-queue";

const owner = UserId.make("owner");
const builtRelease = "2.1.0";
const serverRelease = "2.2.0";
const manifestEntry = "manifest/plugin.ts";
const rebuilt = PluginPackageId.make("test/rebuilt");
const broken = PluginPackageId.make("test/broken");
const concurrent = PluginPackageId.make("test/concurrent");
const evolving = PluginPackageId.make("test/evolving");
const unavailable = PluginPackageId.make("test/unavailable");

const manifestFor = (
	packageId: PluginPackageId,
	ryotRelease: string,
	overrides: Partial<PluginManifest>,
): PluginManifest => ({
	...fixtureManifest(packageId),
	hooks: [],
	scripts: [],
	ryotRelease,
	entitySchemas: [],
	signalSchemas: [],
	relationshipSchemas: [],
	...overrides,
});

// Each plugin's source names its package, so the fake builder knows which one it builds.
const sourceFiles = (packageId: PluginPackageId, marker = "") => ({
	[manifestEntry]: new TextEncoder().encode(`${packageId}${marker}`),
});

const builtPackage = (
	packageId: PluginPackageId,
	ryotRelease: string,
	marker = "",
	overrides: Partial<PluginManifest> = {},
): BuiltPluginPackage => {
	const files = sourceFiles(packageId, marker);
	return {
		...recordedAsBuilt(
			withCatalogs({
				compiledScripts: [],
				manifest: manifestFor(packageId, ryotRelease, overrides),
			}),
		),
		source: { files, hash: pluginSourceHash(files) },
	};
};

const installBuilt = (pluginPackage: BuiltPluginPackage) =>
	normalizePluginSource(pluginPackage.manifest, archiveSource(pluginPackage)).pipe(
		Effect.flatMap((source) => installRevisionPackage(normalizePluginPackage(source), owner)),
	);

const builds = Ref.makeUnsafe<Readonly<Record<string, unknown>>>({});

const builderLayer = Layer.effect(
	PluginSourceBuilder,
	Effect.gen(function* () {
		const services = yield* Effect.context<
			DatabaseSession | PluginRepository | PluginInstallationRepository
		>();
		return PluginSourceBuilder.of({
			build: ({ tree, ...input }) =>
				Effect.gen(function* () {
					const packageId = PluginPackageId.make(new TextDecoder().decode(tree[manifestEntry]));
					yield* Ref.update(builds, (current) => ({ ...current, [packageId]: input }));
					if (packageId === broken) {
						return yield* pluginBuildFailure([
							{
								line: 1,
								code: "TS2304",
								phase: "compile",
								severity: "error",
								file: manifestEntry,
								message: "Cannot find name 'definePlugin'.",
							},
						]);
					}
					if (packageId === unavailable) {
						return yield* new PluginBuildUnavailable({
							message: "No compiler worker is available",
						});
					}
					if (packageId === concurrent) {
						yield* installBuilt(builtPackage(concurrent, input.ryotRelease, " changed")).pipe(
							Effect.provideContext(services),
							Effect.orDie,
						);
					}
					return { warnings: [], pluginPackage: builtPackage(packageId, input.ryotRelease) };
				}),
		});
	}),
);

const serviceLayer = PluginInstallationService.layer.pipe(
	Layer.provide(
		PluginIngestionLock.layer.pipe(
			Layer.provide(Layer.succeed(PluginRevisionActivation, { activated: () => Effect.void })),
		),
	),
	Layer.provide(
		Layer.mergeAll(
			builderLayer,
			entitlementsLayer(["pro"]),
			PluginCatalogInvalidator.layer,
			Layer.effect(PluginSavedViewReferences, PluginSavedViewReferences.make),
			JobQueue.layer,
			Layer.mock(UploadIntentsService)({
				deleteTemporaryUpload: () => Effect.void,
				claimTemporaryUpload: () =>
					Effect.succeed({
						fileName: "plugin.zip",
						intentId: "push-intent",
						resolvedPath: "/tmp/plugin.zip",
						leaseExpiresAt: "2026-08-27T00:00:00.000Z",
						locator: { key: "push-upload", type: "local" as const },
					}),
			}),
			Layer.mock(ObjectStorageService)({
				openObject: () =>
					Effect.succeed(
						Stream.make(
							writePluginArchive({ ryotRelease: serverRelease, source: sourceFiles(concurrent) }),
						),
					),
			}),
			PluginInstallationLifecycleDispatcher.layer,
			Layer.succeed(SystemPlugins, { sources: [], packageIds: new Set<PluginPackageId>() }),
			Layer.succeed(PluginIngestionRetirement, { retire: () => Effect.void }),
		),
	),
	Layer.provideMerge(revisionDatabaseLayer),
);

const activeRevisions = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	return yield* session.run((db) =>
		db
			.select({
				packageId: tables.plugin.packageId,
				builtRelease: tables.plugin.builtRelease,
				contentHash: tables.pluginRevision.contentHash,
				needsUpdate: pluginNeedsUpdate(tables.plugin.rebuildFailedRelease),
			})
			.from(tables.plugin)
			.innerJoin(
				tables.pluginRevision,
				eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
			)
			.orderBy(asc(tables.plugin.packageId)),
	);
});

layer(serviceLayer)("plugin revision rebuild", (it) => {
	it.effect(
		"rebuilds stale private plugins under the server's release and keeps failed ones",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				for (const packageId of [broken, concurrent, rebuilt]) {
					yield* installBuilt(builtPackage(packageId, builtRelease));
				}
				const before = yield* activeRevisions;
				const rebuild = service
					.rebuildStalePrivatePlugins()
					.pipe(Effect.provideService(ServerRelease, serverRelease));
				yield* rebuild;
				const after = yield* activeRevisions;
				const changed = yield* Effect.map(
					normalizePluginSource(
						builtPackage(concurrent, serverRelease, " changed").manifest,
						archiveSource(builtPackage(concurrent, serverRelease, " changed")),
					),
					({ contentHash }) => contentHash,
				);
				const build = { owner, lane: "background", ryotRelease: serverRelease };
				expect(yield* Ref.get(builds)).toEqual({
					[broken]: build,
					[rebuilt]: build,
					[concurrent]: build,
				});
				const [failed, skipped, updated] = after;
				const [original, , replaced] = before;
				assert(original);
				assert(replaced);
				expect(failed).toEqual({ ...original, needsUpdate: true });
				expect(skipped).toEqual({
					needsUpdate: false,
					contentHash: changed,
					packageId: concurrent,
					builtRelease: serverRelease,
				});
				expect(updated).toMatchObject({ needsUpdate: false, builtRelease: serverRelease });
				expect(updated?.contentHash).not.toBe(replaced.contentHash);

				yield* Ref.set(builds, {});
				yield* rebuild;
				expect(yield* Ref.get(builds)).toEqual({});

				yield* queuePluginRevisionRebuild(yield* JobQueue.make);
				expect((yield* activeRevisions)[0]?.needsUpdate).toBe(false);
			}),
		testTimeout,
	);
});

const rebuildUnder = (release: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.rebuildStalePrivatePlugins().pipe(Effect.provideService(ServerRelease, release)),
	);

layer(serviceLayer)("plugin revision rebuild refusals", (it) => {
	it.effect(
		"records a rebuilt package that the update path refuses",
		() =>
			Effect.gen(function* () {
				yield* installBuilt(
					builtPackage(evolving, builtRelease, "", { userSettingsSchema: { fields: {} } }),
				);
				const [before] = yield* activeRevisions;
				assert(before);
				yield* rebuildUnder(serverRelease);
				expect(yield* activeRevisions).toEqual([{ ...before, needsUpdate: true }]);
			}),
		testTimeout,
	);
});

layer(serviceLayer)("plugin revision rebuild without a builder", (it) => {
	it.effect(
		"rebuilds the other plugins, then fails the pass once",
		() =>
			Effect.gen(function* () {
				for (const packageId of [rebuilt, unavailable]) {
					yield* installBuilt(builtPackage(packageId, builtRelease));
				}
				expect(yield* Effect.flip(rebuildUnder(serverRelease))).toBeInstanceOf(
					PluginBuildUnavailable,
				);
				expect(yield* activeRevisions).toMatchObject([
					{ packageId: rebuilt, needsUpdate: false, builtRelease: serverRelease },
					{ builtRelease, needsUpdate: false, packageId: unavailable },
				]);
			}),
		testTimeout,
	);
});

layer(serviceLayer)("plugin revision rebuild of releases this server can't run", (it) => {
	it.effect(
		"leaves plugins this release can't run without building them",
		() =>
			Effect.gen(function* () {
				yield* installBuilt(builtPackage(evolving, "1.0.0"));
				yield* installBuilt(builtPackage(rebuilt, "2.3.0"));
				const before = yield* activeRevisions;
				yield* Ref.set(builds, {});
				yield* rebuildUnder(serverRelease);
				expect(yield* Ref.get(builds)).toEqual({});
				expect(yield* activeRevisions).toEqual(before);
			}),
		testTimeout,
	);
});

layer(serviceLayer)("plugin push", (it) => {
	it.effect(
		"refuses a push whose plugin changes while the push builds",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const { pluginId } = yield* installBuilt(builtPackage(concurrent, serverRelease));
				const failure = yield* Effect.flip(
					service
						.pushPrivatePlugin({ userId: owner, uploadToken: "push" })
						.pipe(Effect.provideService(ServerRelease, serverRelease)),
				);
				expect(failure).toEqual(
					new PluginConflictError({
						reason: { code: "source-revision-stale", pluginId: PluginId.make(pluginId) },
					}),
				);
				const changed = builtPackage(concurrent, serverRelease, " changed");
				const { contentHash } = yield* normalizePluginSource(
					changed.manifest,
					archiveSource(changed),
				);
				expect((yield* activeRevisions).map((revision) => revision.contentHash)).toEqual([
					contentHash,
				]);
			}),
		testTimeout,
	);
});
