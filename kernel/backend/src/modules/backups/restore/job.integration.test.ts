import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { DbError } from "@ryot-io/contract/errors";
import { BackupBadRequest } from "@ryot-io/contract/modules/backups/schemas";
import { BackupRunId, UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { derivedFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { CryptoHasher } from "bun";
import { sql } from "drizzle-orm";
import { Context, Effect, FileSystem, Layer, Ref, Stream } from "effect";

import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { FoldMarks } from "#modules/derived-values/marks";
import { PluginCatalogInvalidator } from "#modules/plugins/catalog/events";
import { PluginBackupRestore } from "#modules/plugins/packages/backup-restore";
import { DatabaseSession } from "#platform/db/session";
import { deleteFailed, missingObject } from "#platform/storage/errors";
import { databaseLayer, makeAppConfigLayer, type MockOverrides } from "#testing/effect";

import { createArchiveStream } from "../archive/archive";
import { archiveFixtureInput } from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import { archivePluginDefinitionContract } from "../archive/schemas";
import { BackupsRepository } from "../runs/repository";
import { BackupAccountCleanliness } from "./account-cleanliness";
import {
	BackupRestoreError,
	RestoreBackupOperations,
	RestoreBackupOperationsLive,
	runRestoreBackupJob,
} from "./job";
import { memoryStagingLayer } from "./staging.test-support";
import { BackupRestoreWriter, preflightProvenance, resolveRequiredPluginIds } from "./writer";

const localTempDir = "/tmp/ryot-backup-restore-tests";
const EMPTY_SHA256 = new CryptoHasher("sha256").digest("hex");
const userId = UserId.make("user-id");
const runId = BackupRunId.make("run-id");
const payload = { runId, userId, uploadToken: "upload-token" };
const runningRun = {
	id: runId,
	progress: 5,
	failure: null,
	expiresAt: null,
	finishedAt: null,
	artifactProvider: null,
	kind: "restore" as const,
	status: "running" as const,
	createdAt: "2026-08-23T12:00:00.000Z",
	startedAt: "2026-08-23T12:01:00.000Z",
};

const mockWriter = Layer.mock(BackupRestoreWriter);
const mockRepository = Layer.mock(BackupsRepository);
const mockPluginRestore = Layer.mock(PluginBackupRestore);
const mockUploadIntents = Layer.mock(UploadIntentsService);
const mockManagedAssets = Layer.mock(ManagedAssetsService);
const mockObjectStorage = Layer.mock(ObjectStorageService);
const mockCleanliness = Layer.mock(BackupAccountCleanliness);

type RestoreFake = {
	readonly session: DatabaseSession["Service"];
	readonly record: (call: string) => Effect.Effect<void>;
	readonly addObject: (key: string) => Effect.Effect<void>;
	readonly removeObject: (key: string) => Effect.Effect<void>;
};

type RestoreDependencyOverrides = {
	writer?: MockOverrides<typeof mockWriter>;
	repository?: MockOverrides<typeof mockRepository>;
	cleanliness?: MockOverrides<typeof mockCleanliness>;
	pluginRestore?: MockOverrides<typeof mockPluginRestore>;
	uploadIntents?: MockOverrides<typeof mockUploadIntents>;
	managedAssets?: MockOverrides<typeof mockManagedAssets>;
	objectStorage?: MockOverrides<typeof mockObjectStorage>;
};

class FakeRestoreDependencies extends Context.Service<
	FakeRestoreDependencies,
	{
		readonly calls: Effect.Effect<ReadonlyArray<string>>;
		readonly stagedObjects: Effect.Effect<ReadonlySet<string>>;
	}
>()(
	"@ryot-io/kernel-backend/modules/backups/restore/job.integration.test/FakeRestoreDependencies",
) {}

const makeLayer = (
	overrides: (fake: RestoreFake) => RestoreDependencyOverrides,
	fileSystem: Layer.Layer<FileSystem.FileSystem> = BunFileSystem.layer,
) =>
	RestoreBackupOperationsLive.pipe(
		Layer.provideMerge(FoldMarks.layer),
		Layer.provideMerge(PluginCatalogInvalidator.layer),
		Layer.provideMerge(
			Layer.mergeAll(
				fileSystem,
				makeAppConfigLayer({ fileStorage: { localTempDir } }),
				databaseLayer,
				memoryStagingLayer,
				Layer.unwrap(
					Effect.gen(function* () {
						const calls = yield* Ref.make<ReadonlyArray<string>>([]);
						const objects = yield* Ref.make<ReadonlySet<string>>(new Set());
						const input = overrides({
							session: yield* DatabaseSession,
							record: (call) => Ref.update(calls, (all) => [...all, call]),
							addObject: (key) => Ref.update(objects, (all) => new Set(all).add(key)),
							removeObject: (key) =>
								Ref.update(objects, (all) => {
									const next = new Set(all);
									next.delete(key);
									return next;
								}),
						});
						return Layer.mergeAll(
							Layer.succeed(FakeRestoreDependencies, {
								calls: Ref.get(calls),
								stagedObjects: Ref.get(objects),
							}),
							mockRepository(input.repository ?? {}),
							mockWriter({
								preflight: preflightProvenance,
								stageArchive: () => Effect.void,
								restoreArchive: () => Effect.void,
								preflightArchive: () => Effect.void,
								archivedWorkspaces: () => Stream.empty,
								...input.writer,
							}),
							mockCleanliness(input.cleanliness ?? {}),
							mockUploadIntents(input.uploadIntents ?? {}),
							mockManagedAssets(input.managedAssets ?? {}),
							mockObjectStorage(input.objectStorage ?? {}),
							mockPluginRestore({
								prepare: () => Effect.succeed([]),
								restoreWorkspaces: () => Effect.void,
								lockIngestionForUser: () => Effect.void,
								persist: () => Effect.succeed(new Map()),
								buildDefinitions: () =>
									Effect.succeed({
										savedViews: {},
										entitySchemas: {},
										signalSchemas: {},
										calendarSources: {},
										relationshipSchemas: {},
									}),
								...input.pluginRestore,
							}),
						);
					}),
				).pipe(Layer.provide(databaseLayer)),
			),
		),
	);

const archiveLocator = { intentId: "intent-id", key: "temporary/archive.zip" };

const emptyRecords = {
	entities: [],
	reminders: [],
	foldValues: [],
	savedViews: [],
	integrations: [],
	publications: [],
	installations: [],
	relationships: [],
	privatePlugins: [],
	entityDependencies: [],
	calendarSourceOverrides: [],
	notificationSubscriptions: [],
	profile: {
		image: null,
		name: "User",
		pluginPublisher: null,
		preferences: {
			weekStart: null,
			interfaceLocale: null,
			contentLanguage: null,
			reportingTimeZone: UTC,
			disableIntegrations: false,
			ratingScale: "hundred" as const,
		},
	},
};

const archiveWithAsset = (asset: Uint8Array) => {
	const sha256 = new CryptoHasher("sha256").update(asset).digest("hex");
	return createArchiveStream(
		archiveFixtureInput({
			redactions: [],
			requiredPlugins: [],
			records: emptyRecords,
			archiveId: "archive-id",
			appVersion: "backend-v1",
			createdAt: "2026-08-23T12:00:00.000Z",
			events: { count: 0, bytes: 0, chunks: [], sha256: EMPTY_SHA256 },
			assets: [
				{
					chunks: [asset],
					metadata: {
						sha256,
						size: asset.byteLength,
						path: `assets/${sha256}`,
						contentType: "application/octet-stream",
					},
				},
			],
		}),
	);
};

const openArchive = (archive: ReturnType<typeof createArchiveStream>) => () =>
	Effect.succeed(archive.pipe(Stream.mapError(() => missingObject())));

layer(
	makeLayer(({ record }) => ({
		repository: { getRunById: () => Effect.succeed(runningRun) },
		pluginRestore: { persist: () => record("persist").pipe(Effect.as(new Map())) },
		cleanliness: {
			assertAccountIsClean: () => record("replace-account").pipe(Effect.as(undefined)),
		},
		writer: {
			restoreArchive: () => record("restore").pipe(Effect.asVoid),
			assertRequiredPlugins: (required) => resolveRequiredPluginIds(required, []),
		},
		objectStorage: {
			permanentStorageProvider: Effect.succeed("local" as const),
			openObject: openArchive(
				createArchiveStream(
					archiveFixtureInput({
						assets: [],
						redactions: [],
						appVersion: "test",
						records: emptyRecords,
						archiveId: "required-system",
						createdAt: "2026-10-01T00:00:00.000Z",
						events: { count: 0, bytes: 0, chunks: [], sha256: EMPTY_SHA256 },
						requiredPlugins: [
							{
								version: "1.0.0",
								contentHash: "a".repeat(64),
								packageId: fixtureManifest().metadata.packageId,
								definitionContract: archivePluginDefinitionContract(fixtureManifest()),
							},
						],
					}),
				),
			),
		},
	})),
)((test) => {
	test.effect(
		"fails a missing system requirement before asset staging or account writes",
		() =>
			Effect.gen(function* () {
				const error = yield* (yield* RestoreBackupOperations)
					.restore(payload, archiveLocator)
					.pipe(Effect.flip);
				expect(error.failure).toMatchObject({
					code: "required-plugin-unavailable",
					packageId: fixtureManifest().metadata.packageId,
				});
				expect(yield* (yield* FakeRestoreDependencies).calls).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => ({
		cleanliness: { assertAccountIsClean: () => record("cleanliness").pipe(Effect.as(undefined)) },
		repository: {
			getRunById: () => Effect.succeed(runningRun),
			markRunRunning: () => Effect.die("running replay must not update the run"),
		},
	})),
)((test) => {
	test.effect(
		"replays a running restore without changing its start state",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				expect(yield* operations.begin(payload)).toBe(true);
				expect(
					(yield* (yield* FakeRestoreDependencies).calls).filter((call) => call === "cleanliness"),
				).toHaveLength(0);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => ({
		uploadIntents: {
			claimTemporaryUpload: (_token, _userId, claimant) =>
				record(`claimant:${claimant}`).pipe(
					Effect.as({
						derivative: null,
						intentId: "intent-id",
						fileName: "archive.zip",
						resolvedPath: "/isolated-test/archive.zip",
						leaseExpiresAt: "2026-08-23T13:00:00.000Z",
						locator: { type: "local" as const, key: "temporary/archive.zip" },
					}),
				),
		},
	})),
)((test) => {
	test.effect(
		"uses the restore run as the durable temporary upload claimant",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				expect(yield* operations.claim(payload)).toMatchObject({ intentId: "intent-id" });
				expect((yield* (yield* FakeRestoreDependencies).calls).at(-1)).toBe(`claimant:${runId}`);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(() => ({
		writer: { restoreArchive: () => Effect.die("completed replay must not restore rows") },
		objectStorage: { openObject: () => Effect.die("completed replay must not read the archive") },
		repository: {
			getRunById: () => Effect.succeed({ ...runningRun, status: "completed" as const }),
		},
	})),
)((test) => {
	test.effect(
		"skips begin, archive validation and mutation after completion",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				expect(yield* operations.begin(payload)).toBe(false);
				yield* operations.restore(payload, archiveLocator);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => ({
		repository: { completeRun: () => Effect.die("cleanup must not complete the run") },
		uploadIntents: {
			deleteTemporaryUpload: () =>
				record("delete").pipe(Effect.andThen(Effect.fail(deleteFailed()))),
		},
	})),
)((test) => {
	test.effect(
		"retries unavailable temporary cleanup without accessing run persistence",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				yield* operations.cleanup(payload, archiveLocator);
				expect(yield* (yield* FakeRestoreDependencies).calls).toEqual([
					"delete",
					"delete",
					"delete",
				]);
			}),
		testTimeout,
	);
});

const failingSpoolCleanupFileSystem = Layer.effect(
	FileSystem.FileSystem,
	Effect.map(FileSystem.FileSystem, (fs) =>
		derivedFake(fs, { remove: () => Effect.die("spool cleanup failed") }),
	),
).pipe(Layer.provide(BunFileSystem.layer));

layer(
	makeLayer(
		() => ({
			cleanliness: { assertAccountIsClean: () => Effect.void.pipe(Effect.as(undefined)) },
			writer: {
				restoreArchive: () => Effect.void,
				assertRequiredPlugins: () => Effect.succeed(new Map()),
			},
			repository: {
				getRunById: () => Effect.succeed(runningRun),
				completeRun: () => Effect.succeed({ ...runningRun, status: "completed" as const }),
			},
			objectStorage: {
				permanentStorageProvider: Effect.succeed("local" as const),
				openObject: openArchive(
					createArchiveStream(
						archiveFixtureInput({
							assets: [],
							redactions: [],
							requiredPlugins: [],
							records: emptyRecords,
							archiveId: "archive-id",
							appVersion: "backend-v1",
							createdAt: "2026-08-23T12:00:00.000Z",
							events: { count: 0, bytes: 0, chunks: [], sha256: EMPTY_SHA256 },
						}),
					),
				),
			},
		}),
		failingSpoolCleanupFileSystem,
	),
)((test) => {
	test.effect(
		"keeps a committed restore successful when spool cleanup fails",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				yield* operations.restore(payload, archiveLocator);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => {
		let attempts = 0;
		return {
			cleanliness: { assertAccountIsClean: () => Effect.void.pipe(Effect.as(undefined)) },
			repository: {
				getRunById: () => Effect.succeed(runningRun),
				completeRun: () => Effect.succeed({ ...runningRun, status: "completed" as const }),
			},
			writer: {
				assertRequiredPlugins: () => Effect.succeed(new Map()),
				restoreArchive: () =>
					Effect.gen(function* () {
						yield* record("restore");
						if (++attempts === 1) {
							return yield* new DbError({ code: "40P01", message: "deadlock detected" });
						}
						return yield* Effect.void;
					}),
			},
			objectStorage: {
				permanentStorageProvider: Effect.succeed("local" as const),
				openObject: openArchive(
					createArchiveStream(
						archiveFixtureInput({
							assets: [],
							redactions: [],
							requiredPlugins: [],
							records: emptyRecords,
							archiveId: "archive-id",
							appVersion: "backend-v1",
							createdAt: "2026-08-23T12:00:00.000Z",
							events: { count: 0, bytes: 0, chunks: [], sha256: EMPTY_SHA256 },
						}),
					),
				),
			},
		};
	}),
)((test) => {
	test.effect(
		"retries a deadlocked restore transaction",
		() =>
			Effect.gen(function* () {
				yield* (yield* RestoreBackupOperations).restore(payload, archiveLocator);
				expect(yield* (yield* FakeRestoreDependencies).calls).toEqual(["restore", "restore"]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer(() => ({
		repository: { getRunById: () => Effect.succeed(runningRun) },
		cleanliness: { assertAccountIsClean: () => Effect.void.pipe(Effect.as(undefined)) },
		writer: {
			assertRequiredPlugins: () => Effect.succeed(new Map()),
			restoreArchive: () =>
				Effect.fail(new BackupBadRequest({ reason: { code: "asset-forbidden" } })),
		},
		objectStorage: {
			permanentStorageProvider: Effect.succeed("local" as const),
			openObject: openArchive(
				createArchiveStream(
					archiveFixtureInput({
						assets: [],
						redactions: [],
						requiredPlugins: [],
						records: emptyRecords,
						archiveId: "archive-id",
						appVersion: "backend-v1",
						createdAt: "2026-08-23T12:00:00.000Z",
						events: { count: 0, bytes: 0, chunks: [], sha256: EMPTY_SHA256 },
					}),
				),
			),
		},
	})),
)((test) => {
	test.effect(
		"records a forbidden restored asset reference as an invalid archive entry",
		() =>
			Effect.gen(function* () {
				const error = yield* (yield* RestoreBackupOperations)
					.restore(payload, archiveLocator)
					.pipe(Effect.flip);
				expect(error.failure).toEqual({ issue: "invalid-entry", code: "archive-invalid" });
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => ({
		repository: { getRunById: () => Effect.succeed(runningRun) },
		writer: { assertRequiredPlugins: () => Effect.succeed(new Map()) },
		objectStorage: {
			openObject: openArchive(archiveWithAsset(new TextEncoder().encode("unstaged asset"))),
		},
		managedAssets: {
			stageContentAddressedPermanentAsset: () =>
				record("stage").pipe(Effect.andThen(Effect.die("package failure staged an asset"))),
		},
		pluginRestore: {
			persist: () => record("persist").pipe(Effect.as(new Map())),
			prepare: () => Effect.fail(archiveError("invalid_entry", "Plugin compilation failed")),
		},
	})),
)((test) => {
	test.effect(
		"stops before plugin persistence and asset staging when package preflight fails",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				yield* operations.restore(payload, archiveLocator).pipe(Effect.flip);
				const calls = yield* (yield* FakeRestoreDependencies).calls;
				expect(calls).not.toContain("persist");
				expect(calls).not.toContain("stage");
			}),
		testTimeout,
	);
});

layer(
	makeLayer(({ record }) => ({
		uploadIntents: {
			deleteTemporaryUpload: () =>
				record("delete").pipe(Effect.andThen(Effect.fail(deleteFailed()))),
		},
		repository: {
			getRunById: () => Effect.succeed(runningRun),
			failRun: (input) =>
				record(`fail:${input.failure.code}`).pipe(
					Effect.as({ ...runningRun, status: "failed" as const }),
				),
		},
	})),
)((test) => {
	test.effect(
		"records a safe specific failure before best-effort temporary cleanup",
		() =>
			Effect.gen(function* () {
				const operations = yield* RestoreBackupOperations;
				yield* operations.fail(
					payload,
					new BackupRestoreError({
						failure: {
							requiredVersion: "2",
							code: "required-plugin-unavailable",
							packageId: fixtureManifest().metadata.packageId,
						},
					}),
					archiveLocator,
				);
				expect(yield* (yield* FakeRestoreDependencies).calls).toEqual([
					"fail:required-plugin-unavailable",
					"delete",
					"delete",
					"delete",
				]);
			}),
		testTimeout,
	);
});

const rollbackSchema = `restore_rollback_${crypto.randomUUID().replaceAll("-", "")}`;
const rollbackCreatedAt = new Date(0);

layer(
	makeLayer(({ session, addObject, removeObject }) => ({
		cleanliness: { assertAccountIsClean: () => Effect.void.pipe(Effect.as(undefined)) },
		repository: {
			getRunById: () => Effect.succeed(runningRun),
			completeRun: () => Effect.die("failed transaction must not complete"),
		},
		objectStorage: {
			permanentStorageProvider: Effect.succeed("local" as const),
			openObject: openArchive(archiveWithAsset(new TextEncoder().encode("restore asset"))),
		},
		writer: {
			assertRequiredPlugins: () => Effect.succeed(new Map()),
			restoreArchive: () =>
				session.run((db) =>
					Effect.gen(function* () {
						yield* db
							.execute(
								sql`insert into ${sql.identifier(rollbackSchema)}.restore_row (id) values ('domain-row')`,
							)
							.pipe(Effect.orDie);
						return yield* archiveError("invalid_entry", "Crafted restore row is invalid");
					}),
				),
		},
		managedAssets: {
			registerManagedAssetInLockedTransaction: (metadata) =>
				session.run((db) =>
					db
						.execute(
							sql`insert into ${sql.identifier(rollbackSchema)}.restore_row (id) values ('managed-asset')`,
						)
						.pipe(
							Effect.orDie,
							Effect.as({ ...metadata, retiredAt: null, createdAt: rollbackCreatedAt }),
						),
				),
			cleanupStagedPermanentAsset: (staged) =>
				Effect.gen(function* () {
					const rows = yield* session.run((db) =>
						db
							.select({ id: sql<string>`id` })
							.from(sql`${sql.identifier(rollbackSchema)}.restore_row`)
							.where(sql`id = 'managed-asset'`)
							.pipe(Effect.orDie),
					);
					if (rows.length === 0) {
						yield* removeObject(staged.locator.key);
					}
				}),
			stageContentAddressedPermanentAsset: (input) => {
				const { stream, ...metadata } = input;
				return Stream.runDrain(stream.pipe(Stream.mapError(() => missingObject()))).pipe(
					Effect.as({
						created: true,
						metadata: { ...metadata, key: `permanent/${input.sha256}.bin` },
						locator: { type: "local" as const, key: `permanent/${input.sha256}.bin` },
					}),
					Effect.tap(({ locator }) => addObject(locator.key)),
				);
			},
		},
	})),
)((test) => {
	test.effect(
		"rolls back managed assets and domain rows and removes newly staged objects",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db.execute(sql`create schema ${sql.identifier(rollbackSchema)}`),
				);
				yield* session.run((db) =>
					db.execute(
						sql`create table ${sql.identifier(rollbackSchema)}.restore_row (id text primary key)`,
					),
				);
				const operations = yield* RestoreBackupOperations;
				const error = yield* operations.restore(payload, archiveLocator).pipe(Effect.flip);
				expect(error.failure).toEqual({ issue: "invalid-entry", code: "archive-invalid" });
				const rows = yield* session.run((db) =>
					db
						.select({ id: sql<string>`id` })
						.from(sql`${sql.identifier(rollbackSchema)}.restore_row`),
				);
				expect(rows).toHaveLength(0);
				expect([...(yield* (yield* FakeRestoreDependencies).stagedObjects)]).toEqual([]);
			}).pipe(
				Effect.ensuring(
					Effect.flatMap(DatabaseSession, (session) =>
						session
							.run((db) =>
								db.execute(sql`drop schema if exists ${sql.identifier(rollbackSchema)} cascade`),
							)
							.pipe(Effect.orDie),
					),
				),
			),
		testTimeout,
	);
});

class FakeRestoreOperations extends Context.Service<
	FakeRestoreOperations,
	{ readonly calls: Effect.Effect<ReadonlyArray<string>> }
>()("@ryot-io/kernel-backend/modules/backups/restore/job.integration.test/FakeRestoreOperations") {}

const recordingOperationsLayer = Layer.unwrap(
	Effect.gen(function* () {
		const calls = yield* Ref.make<ReadonlyArray<string>>([]);
		const record = (call: string) => Ref.update(calls, (all) => [...all, call]);
		return Layer.mergeAll(
			Layer.succeed(FakeRestoreOperations, { calls: Ref.get(calls) }),
			Layer.mock(RestoreBackupOperations, {
				fail: () => record("fail"),
				restore: () => record("restore"),
				cleanup: () => record("cleanup"),
				begin: () => record("begin").pipe(Effect.as(true)),
				claim: () =>
					record("claim").pipe(Effect.as({ intentId: "intent", key: "temporary/input.zip" })),
			}),
		);
	}),
);

layer(recordingOperationsLayer)((test) => {
	test.effect(
		"runs restore claim, direct writes, and cleanup without application hooks",
		() =>
			Effect.gen(function* () {
				yield* runRestoreBackupJob(
					{ runId, userId, uploadToken: "token" },
					{ id: "job", attempt: 1, final: false },
				);
				expect(yield* (yield* FakeRestoreOperations).calls).toEqual([
					"begin",
					"claim",
					"restore",
					"cleanup",
				]);
			}),
		testTimeout,
	);
});
