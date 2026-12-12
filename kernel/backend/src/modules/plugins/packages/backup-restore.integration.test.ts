import { describe, expect } from "bun:test";

import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import type { DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { clientArtifactMetadata, clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { partialFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer, Ref, Schema, Stream } from "effect";

import { archiveError } from "#modules/backups/archive/error";
import { ArchivePrivatePluginRecord } from "#modules/backups/archive/schemas";
import { DefinitionRepository } from "#modules/definitions/repository";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import { databaseLayer } from "#testing/effect";

import { PluginPendingActivationRepository } from "../activations/repository";
import {
	fixtureClientArtifact,
	fixturePluginSource,
	recordedAsBuilt,
	withCatalogs,
} from "../source.test-support";
import { PluginBackupRestore } from "./backup-restore";
import { PluginIngestionLock } from "./ingestion-lock";
import { checkPluginSource, pluginContentHash } from "./pipeline";
import { PluginRepository } from "./repository";
import { revisionDatabaseLayer } from "./revision.test-support";

const privateManifest = () => ({
	...fixtureManifest(),
	crons: [],
	hooks: [],
	scripts: [],
	workflows: [],
	providers: [],
	operations: [],
	savedViews: [],
	entitySchemas: [],
	signalSchemas: [],
	userBootstrap: [],
	calendarSources: [],
	relationshipSchemas: [],
});

const snapshot = {
	definitions: {
		savedViews: {},
		entitySchemas: {},
		signalSchemas: {},
		calendarSources: {},
		relationshipSchemas: {},
	},
};

const reservedPackageId = testPluginPackageId();

const reservedPackages = Layer.mock(PluginIngestionLock)({
	reservedSystemPackageIds: () => Effect.succeed(new Set([reservedPackageId])),
});

class FakeBackupRepository extends Context.Service<
	FakeBackupRepository,
	{ readonly persists: Effect.Effect<number> }
>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/backup-restore.integration.test/FakeBackupRepository",
) {}

const makeLayer = (input?: { readonly definitions?: DefinitionSnapshot }) => {
	const fakesLayer = Layer.effectContext(
		Effect.gen(function* () {
			const persists = yield* Ref.make(0);
			return Context.make(
				PluginRepository,
				partialFake<PluginRepository["Service"]>({
					lockIngestionForUser: () => Effect.void,
					listActiveSystemPlugins: () => Effect.succeed([]),
					listPortablePluginMetadata: () => Effect.succeed([]),
					persist: () => Ref.update(persists, (count) => count + 1).pipe(Effect.as("plugin-id")),
				}),
			).pipe(Context.add(FakeBackupRepository, { persists: Ref.get(persists) }));
		}),
	);
	return PluginBackupRestore.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				reservedPackages,
				Layer.mock(JobQueue)({ enqueue: () => Effect.succeed(true) }),
				Layer.mock(DefinitionRepository)({
					getGlobalSnapshot: Effect.succeed(input?.definitions ?? snapshot.definitions),
				}),
			),
		),
		Layer.provideMerge(fakesLayer),
		Layer.provideMerge(databaseLayer),
	);
};

layer(makeLayer())((test) => {
	test.effect(
		"prepares a source-free private package with binary compiled client assets",
		() => {
			const base = privateManifest();
			const manifest = {
				...base,
				client: {
					homeView: null,
					exports: {
						card: {
							entry: "client/card.tsx",
							kind: "component" as const,
							automaticEntityPresentations: false,
						},
					},
				},
			};
			const files = [
				...fixtureClientArtifact(manifest.metadata.packageId, manifest.client).files,
				{
					name: "asset.png",
					staticImports: [],
					contentType: "image/png",
					contents: new Uint8Array([0x00, 0xff, 0x80, 0x41]),
				},
			];
			const compiledClient = {
				...clientArtifactMetadata(manifest.metadata.packageId, files, {
					imports: [],
					clientDeclarationHash: clientDeclarationHash(manifest.client),
				}),
				files,
			};
			const contentHash = pluginContentHash(
				fixturePluginSource.hash,
				manifest,
				manifestCatalogs(manifest),
				[],
				compiledClient,
			);
			return Effect.gen(function* () {
				const service = yield* PluginBackupRestore;
				const archived = yield* Schema.encodeEffect(ArchivePrivatePluginRecord)(
					withCatalogs({
						manifest,
						contentHash,
						compiledClient,
						compiledScripts: [],
						source: fixturePluginSource.files,
						version: manifest.metadata.version,
						packageId: manifest.metadata.packageId,
						key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
					}),
				);
				expect(archived).not.toHaveProperty("files");
				expect(archived.compiledClient?.files.at(-1)?.contents).toBe("AP+AQQ==");
				const decoded = yield* Schema.decodeEffect(ArchivePrivatePluginRecord)(archived);
				const prepared = yield* service.prepare([
					{ ...decoded, manifest, recordedManifest: decoded.manifest },
				]);

				expect(prepared[0]?.normalized.compiledClient).toEqual(compiledClient);
				expect(prepared[0]?.normalized.contentHash).toBe(contentHash);
				expect(prepared[0]?.normalized).not.toHaveProperty("files");
				const error = yield* service
					.prepare([
						{
							...decoded,
							manifest,
							recordedManifest: decoded.manifest,
							compiledClient: {
								...compiledClient,
								files: files.map((file) =>
									file.name === "asset.png"
										? {
												name: file.name,
												staticImports: [],
												contentType: file.contentType,
												contents: new Uint8Array([0x01, 0xff, 0x80, 0x41]),
											}
										: file,
								),
							},
						},
					])
					.pipe(Effect.flip);
				expect(error).toMatchObject({ reason: "invalid_entry", _tag: "BackupArchiveError" });
			});
		},
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects a private backup package whose source hash is not exact",
		() => {
			const manifest = privateManifest();
			return Effect.gen(function* () {
				const service = yield* PluginBackupRestore;
				const error = yield* service
					.prepare([
						recordedAsBuilt(
							withCatalogs({
								manifest,
								compiledScripts: [],
								contentHash: "a".repeat(64),
								source: fixturePluginSource.files,
								version: manifest.metadata.version,
								packageId: manifest.metadata.packageId,
								key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
							}),
						),
					])
					.pipe(Effect.flip);
				expect(error.message).toContain("source hash");
			});
		},
		testTimeout,
	);
});

layer(
	makeLayer({
		definitions: {
			...snapshot.definitions,
			entitySchemas: {
				collision: {
					icon: "box",
					eventSchemas: {},
					slug: "collision",
					pluginId: "system-id",
					mergeIdentityProperties: [],
					name: { key: "test.collision" },
					propertiesSchema: { fields: {} },
				},
			},
		},
	}),
)((test) => {
	test.effect(
		"permits an equal local definition name owned by another plugin",
		() => {
			const manifest = {
				...privateManifest(),
				entitySchemas: [
					{
						icon: "box",
						eventSchemas: [],
						slug: "collision",
						name: { key: "test.collision" },
						propertiesSchema: { fields: {} },
					},
				],
			};
			const contentHash = pluginContentHash(
				fixturePluginSource.hash,
				manifest,
				manifestCatalogs(manifest),
			);
			return Effect.gen(function* () {
				const service = yield* PluginBackupRestore;
				const prepared = yield* service.prepare([
					recordedAsBuilt(
						withCatalogs({
							manifest,
							contentHash,
							compiledScripts: [],
							source: fixturePluginSource.files,
							version: manifest.metadata.version,
							packageId: manifest.metadata.packageId,
							key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
						}),
					),
				]);
				expect(prepared).toHaveLength(1);
				expect(yield* (yield* FakeBackupRepository).persists).toBe(0);
			});
		},
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"restores precompiled scripts without compiling before persistence",
		() => {
			const entry = "backend/automations/broken.sandbox.ts";
			const manifest = {
				...privateManifest(),
				scripts: [
					{
						entry,
						runtimeImports: [],
						name: "Broken script",
						slug: "fixture.broken",
						capabilities: [] as const,
						oauthConnectionFields: [],
						kind: "operation" as const,
						executableDependencies: [],
						optionalPluginConfigKeys: [],
						requiredPluginConfigKeys: [] as const,
					},
				],
			};
			const compiledScripts = [{ entry, javascript: "export {};" }];
			return Effect.gen(function* () {
				const contentHash = yield* checkPluginSource(manifest, {
					manifest,
					compiledScripts,
					sourceHash: fixturePluginSource.hash,
					catalogs: manifestCatalogs(manifest),
				});
				const service = yield* PluginBackupRestore;
				const prepared = yield* service.prepare([
					recordedAsBuilt(
						withCatalogs({
							manifest,
							contentHash,
							compiledScripts,
							source: fixturePluginSource.files,
							version: manifest.metadata.version,
							packageId: manifest.metadata.packageId,
							key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
						}),
					),
				]);
				expect(prepared[0]?.normalized.scripts[0]?.compiledCode).toBe("export {};");
				expect(prepared[0]?.normalized.scripts[0]).not.toHaveProperty("source");
				const archived = prepared[0];
				assert(archived);
				const tampered = yield* service
					.prepare([{ ...archived, compiledScripts: [{ entry, javascript: "export default 1;" }] }])
					.pipe(Effect.flip);
				expect(tampered.message).toContain("source hash");
				const missing = yield* service
					.prepare([{ ...archived, compiledScripts: [] }])
					.pipe(Effect.flip);
				expect(missing).toMatchObject({ reason: "invalid_entry", _tag: "BackupArchiveError" });
				expect(yield* (yield* FakeBackupRepository).persists).toBe(0);
			});
		},
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects duplicate scoped package identities before persistence",
		() => {
			const manifest = privateManifest();
			const contentHash = pluginContentHash(
				fixturePluginSource.hash,
				manifest,
				manifestCatalogs(manifest),
			);
			return Effect.gen(function* () {
				const service = yield* PluginBackupRestore;
				const prepared = yield* service.prepare([
					recordedAsBuilt(
						withCatalogs({
							manifest,
							contentHash,
							compiledScripts: [],
							source: fixturePluginSource.files,
							version: manifest.metadata.version,
							packageId: manifest.metadata.packageId,
							key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
						}),
					),
				]);
				const error = yield* service.prepare([...prepared, ...prepared]).pipe(Effect.flip);
				expect(error.message).toContain("duplicate private plugin identity");
				expect(yield* (yield* FakeBackupRepository).persists).toBe(0);
			});
		},
		testTimeout,
	);
});

const dependentArchive = (
	packageId: ReturnType<typeof testPluginPackageId>,
	dependencyId: ReturnType<typeof testPluginPackageId>,
) => {
	const base = privateManifest();
	const manifest = {
		...base,
		metadata: { ...base.metadata, packageId },
		dependencies: { peer: { scope: "user" as const, packageId: dependencyId } },
	};
	return recordedAsBuilt(
		withCatalogs({
			manifest,
			packageId,
			compiledScripts: [],
			source: fixturePluginSource.files,
			version: manifest.metadata.version,
			key: pluginPackageKey({ packageId, scope: "user" }),
			contentHash: pluginContentHash(
				fixturePluginSource.hash,
				manifest,
				manifestCatalogs(manifest),
			),
		}),
	);
};

layer(makeLayer())((test) => {
	test.effect(
		"rejects private packages whose dependencies form a cycle before persistence",
		() => {
			const first = testPluginPackageId();
			const second = testPluginPackageId();
			return Effect.gen(function* () {
				const service = yield* PluginBackupRestore;
				const error = yield* service
					.prepare([dependentArchive(first, second), dependentArchive(second, first)])
					.pipe(Effect.flip);
				expect(error).toMatchObject({ reason: "invalid_entry", _tag: "BackupArchiveError" });
				expect(error.message).toContain("cycle");
				expect(yield* (yield* FakeBackupRepository).persists).toBe(0);
			});
		},
		testTimeout,
	);
});

const packageAt = (version: string, packageId = privateManifest().metadata.packageId) => {
	const base = privateManifest();
	const manifest = { ...base, metadata: { ...base.metadata, version, packageId } };
	return {
		manifest,
		scripts: [],
		source: fixturePluginSource,
		contentHash: pluginContentHash(fixturePluginSource.hash, manifest, manifestCatalogs(manifest)),
	};
};

describe("private package backup restore in PostgreSQL", () => {
	layer(
		PluginBackupRestore.layer.pipe(
			Layer.provideMerge(
				Layer.mergeAll(JobQueue.layer, PluginPendingActivationRepository.layer, reservedPackages),
			),
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"restores only the current package as a fresh destination revision and queues its rebuild",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const plugins = yield* PluginRepository;
					const sourceV1 = packageAt("1.0.0");
					const sourceV2 = packageAt("2.0.0");
					const sourcePluginId = yield* session.transaction(
						plugins.persist(recordedAsBuilt(withCatalogs(sourceV1)), {
							scope: "user",
							ownerId: "owner",
						}),
					);
					yield* session.transaction(
						plugins.persist(recordedAsBuilt(withCatalogs(sourceV2)), {
							scope: "user",
							ownerId: "owner",
						}),
					);
					const [current] = yield* plugins.listPrivateForUser("owner");
					expect(current?.contentHash).toBe(sourceV2.contentHash);
					const service = yield* PluginBackupRestore;
					const key = pluginPackageKey({
						scope: "user",
						packageId: sourceV2.manifest.metadata.packageId,
					});
					const prepared = yield* service.prepare([
						recordedAsBuilt(
							withCatalogs({
								key,
								compiledScripts: [],
								manifest: sourceV2.manifest,
								source: fixturePluginSource.files,
								contentHash: sourceV2.contentHash,
								version: sourceV2.manifest.metadata.version,
								packageId: sourceV2.manifest.metadata.packageId,
							}),
						),
					]);
					const destinationPluginId = (yield* session
						.transaction(service.persist(UserId.make("recipient"), prepared))
						.pipe(Effect.provideService(ServerRelease, "11.3.0"))).get(key);
					expect(
						yield* session.run((db) =>
							db
								.select({ status: tables.job.status })
								.from(tables.job)
								.where(eq(tables.job.kind, "plugin-revision-rebuild")),
						),
					).toEqual([{ status: "queued" }]);
					expect(destinationPluginId).toBeDefined();
					expect(destinationPluginId).not.toBe(sourcePluginId);
					const [sourceRevisions, destinationRevisions] = yield* session.run((db) =>
						Effect.all([
							db
								.select()
								.from(tables.pluginRevision)
								.where(eq(tables.pluginRevision.pluginId, sourcePluginId)),
							db
								.select()
								.from(tables.pluginRevision)
								.innerJoin(tables.plugin, eq(tables.plugin.id, tables.pluginRevision.pluginId))
								.where(
									and(
										eq(tables.plugin.ownerId, "recipient"),
										eq(tables.pluginRevision.pluginId, destinationPluginId ?? ""),
									),
								),
						]),
					);
					expect(sourceRevisions).toHaveLength(2);
					expect(destinationRevisions).toHaveLength(1);
					expect(destinationRevisions[0]?.plugin_revision.contentHash).toBe(sourceV2.contentHash);
					expect(destinationRevisions[0]?.plugin_revision.id).not.toBe(
						sourceRevisions.find(({ contentHash }) => contentHash === sourceV2.contentHash)?.id,
					);
				}),
			testTimeout,
		);

		test.effect(
			"discards an activation pending over a restored package",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const plugins = yield* PluginRepository;
					const pendingActivations = yield* PluginPendingActivationRepository;
					const packageId = testPluginPackageId();
					const restored = packageAt("2.0.0", packageId);
					const { manifest } = restored;
					const staged = yield* session.transaction(
						plugins.persistRevision(recordedAsBuilt(withCatalogs(packageAt("1.0.0", packageId))), {
							scope: "user",
							ownerId: "recipient",
						}),
					);
					yield* pendingActivations.upsert({
						source: "push",
						baseRevisionId: null,
						ownerUserId: "recipient",
						pluginId: staged.pluginId,
						revisionId: staged.pluginRevisionId,
						review: {
							impact: [],
							catalogs: {},
							baseCatalogs: {},
							metadata: manifest.metadata,
							changes: [{ kind: "site", origin: "https://api.example.test" }],
						},
					});
					const service = yield* PluginBackupRestore;
					const key = pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId });
					const prepared = yield* service.prepare([
						recordedAsBuilt(
							withCatalogs({
								key,
								manifest,
								compiledScripts: [],
								source: fixturePluginSource.files,
								contentHash: restored.contentHash,
								version: manifest.metadata.version,
								packageId: manifest.metadata.packageId,
							}),
						),
					]);
					const pluginIds = yield* session
						.transaction(service.persist(UserId.make("recipient"), prepared))
						.pipe(Effect.provideService(ServerRelease, "11.3.0"));

					expect(pluginIds.get(key)).toBe(staged.pluginId);
					expect(
						yield* session.run((db) =>
							db
								.select()
								.from(tables.pluginPendingActivation)
								.where(eq(tables.pluginPendingActivation.pluginId, staged.pluginId)),
						),
					).toEqual([]);
				}),
			testTimeout,
		);

		test.effect(
			"refuses a never-activated draft under a system plugin's identity",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const service = yield* PluginBackupRestore;
					const error = yield* session
						.transaction(
							service.restoreWorkspaces(
								UserId.make("recipient"),
								[],
								new Map(),
								Stream.make({
									origin: "assistant" as const,
									packageId: reservedPackageId,
									tree: fixturePluginSource.files,
								}),
							),
						)
						.pipe(Effect.flip);

					expect(error).toEqual(
						archiveError(
							"invalid_entry",
							"Backup plugin workspace identity is reserved",
							"plugin-workspaces.ndjson",
						),
					);
					expect(
						yield* session.run((db) =>
							db
								.select({ id: tables.plugin.id })
								.from(tables.plugin)
								.where(eq(tables.plugin.packageId, reservedPackageId)),
						),
					).toEqual([]);
				}),
			testTimeout,
		);
	});
});
