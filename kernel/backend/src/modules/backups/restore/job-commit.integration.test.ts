import { expect } from "bun:test";
import { tmpdir } from "node:os";

import { BunCrypto, BunFileSystem } from "@effect/platform-bun";
import { DbError } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { anyOf } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { CryptoHasher } from "bun";
import { eq } from "drizzle-orm";
import { Context, DateTime, Deferred, Effect, Exit, Fiber, Layer, Ref, Stream } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { FoldMarks } from "#modules/derived-values/marks";
import { PluginCatalogInvalidator } from "#modules/plugins/catalog/events";
import { PluginBackupRestore } from "#modules/plugins/packages/backup-restore";
import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { RemindersRepository } from "#modules/reminders/repository";
import { DatabaseSession } from "#platform/db/session";
import { deleteFailed, missingObject } from "#platform/storage/errors";
import { user } from "#schema/tables/auth";
import { reminder } from "#schema/tables/reminders";
import { makeAppConfigLayer } from "#testing/effect";

import { createArchiveStream } from "../archive/archive";
import { archiveFixtureInput } from "../archive/archive.test-support";
import { archiveError } from "../archive/error";
import { BackupsRepository } from "../runs/repository";
import { BackupStaging } from "../staging";
import { BackupAccountCleanliness } from "./account-cleanliness";
import { BackupRestoreError, RestoreBackupOperations, RestoreBackupOperationsLive } from "./job";
import { BackupRestoreWriter } from "./writer";

type Scenario =
	| "success"
	| "deadlock"
	| "commit-error"
	| "write-failure"
	| "commit-deadlock"
	| "commit-interrupt"
	| "completion-rollback";

class RestoreDatabaseHarness extends Context.Service<
	RestoreDatabaseHarness,
	{
		readonly committed: Effect.Effect<void>;
		readonly calls: Effect.Effect<ReadonlyArray<string>>;
		readonly configure: (scenario: Scenario) => Effect.Effect<void>;
	}
>()(
	"@ryot-io/kernel-backend/modules/backups/restore/job-commit.integration.test/RestoreDatabaseHarness",
) {}

const profile = {
	image: null,
	name: "Restored profile",
	pluginPublisher: "restored",
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		disableIntegrations: true,
		ratingScale: "ten" as const,
		reportingTimeZone: TimeZone.make("America/New_York"),
	},
};
const restoredReminderDate = DateTime.toDate(DateTime.makeUnsafe("2025-01-01T00:00:00.000Z"));
const archiveLocator = { intentId: "restore-intent", key: "temporary/restore.zip" };
const failure = new BackupRestoreError({
	failure: { operation: "restore", code: "unexpected-failure" },
});

const dependencies = Layer.unwrap(
	Effect.gen(function* () {
		const database = yield* DatabaseSession;
		const repository = yield* BackupsRepository.make;
		const auth = yield* AuthRepository.make;
		const reminders = yield* RemindersRepository.make;
		const calls = yield* Ref.make<ReadonlyArray<string>>([]);
		const committed = yield* Deferred.make<void>();
		const scenario = yield* Ref.make<Scenario>("success");
		const record = (call: string) => Ref.update(calls, (all) => [...all, call]);
		const transaction: DatabaseSession["Service"]["transaction"] = (work) =>
			database
				.transaction(
					work.pipe(
						Effect.tap(() =>
							Effect.gen(function* () {
								yield* record("completion-written");
								if ((yield* Ref.get(scenario)) === "completion-rollback") {
									return yield* new DbError({ message: "transaction rolled back before commit" });
								}
								return yield* Effect.void;
							}),
						),
					),
				)
				.pipe(
					Effect.tap(() =>
						Effect.gen(function* () {
							const current = yield* Ref.get(scenario);
							if (
								current === "commit-error" ||
								current === "commit-deadlock" ||
								current === "commit-interrupt"
							) {
								yield* Ref.set(scenario, "success");
								yield* record("commit-unacknowledged");
								if (current === "commit-interrupt") {
									yield* Deferred.succeed(committed, undefined);
									return yield* Effect.never;
								}
								return yield* new DbError({
									message: "commit acknowledgement lost",
									code: current === "commit-deadlock" ? "40P01" : "08006",
								});
							}
							return yield* Effect.void;
						}),
					),
				);
		return Layer.mergeAll(
			Layer.succeed(BackupsRepository, repository),
			BackupStaging.layer,
			Layer.succeed(RestoreDatabaseHarness, {
				calls: Ref.get(calls),
				committed: Deferred.await(committed),
				configure: (value) => Ref.set(scenario, value).pipe(Effect.andThen(Ref.set(calls, []))),
			}),
			Layer.mock(BackupAccountCleanliness)({
				assertAccountIsClean: () => Effect.void.pipe(Effect.as(undefined)),
			}),
			Layer.mock(PluginBackupRestore)({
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
			}),
			Layer.mock(BackupRestoreWriter)({
				stageArchive: () => Effect.void,
				preflightArchive: () => Effect.void,
				archivedWorkspaces: () => Stream.empty,
				assertRequiredPlugins: () => Effect.succeed(new Map()),
				restoreArchive: (userId, _runId, metadata) =>
					Effect.gen(function* () {
						yield* record("restore");
						yield* auth.setPortableProfile(userId, metadata.profile);
						yield* reminders.insertMany([
							{
								userId,
								entityId: null,
								parentEntityId: null,
								state: "needs-scheduling",
								message: "Restored reminder",
								entityTitle: "Retained target",
								createdAt: restoredReminderDate,
								updatedAt: restoredReminderDate,
								id: `${userId}-restored-reminder`,
								originalSchedule: {
									dueAt: null,
									timezone: null,
									mayHaveSent: true,
									date: "2025-01-01",
								},
							},
						]);
						const current = yield* Ref.get(scenario);
						if (current === "write-failure") {
							return yield* archiveError("invalid_entry", "invalid historical row");
						}
						if (current === "deadlock") {
							yield* Ref.set(scenario, "success");
							return yield* new DbError({ code: "40P01", message: "deadlock detected" });
						}
						return yield* Effect.void;
					}),
			}),
			Layer.succeed(PluginCatalogInvalidator, {
				all: Effect.void,
				user: () => record("catalog-invalidated"),
			}),
			Layer.mock(ManagedAssetsService)({}),
			Layer.mock(UploadIntentsService)({
				deleteTemporaryUpload: () =>
					record("delete").pipe(Effect.andThen(Effect.fail(deleteFailed()))),
			}),
			Layer.mock(ObjectStorageService)({
				permanentStorageProvider: Effect.succeed("local" as const),
				openObject: () =>
					record("open").pipe(
						Effect.as(
							createArchiveStream(
								archiveFixtureInput({
									assets: [],
									redactions: [],
									appVersion: "test",
									requiredPlugins: [],
									archiveId: "atomic-restore",
									createdAt: "2026-10-01T00:00:00.000Z",
									events: {
										count: 0,
										bytes: 0,
										chunks: [],
										sha256: new CryptoHasher("sha256").digest("hex"),
									},
									records: {
										profile,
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
									},
								}),
							).pipe(Stream.mapError(() => missingObject())),
						),
					),
			}),
		).pipe(Layer.provideMerge(Layer.succeed(DatabaseSession, { ...database, transaction })));
	}),
).pipe(Layer.provide(revisionDatabaseLayer));

const operationsLayer = RestoreBackupOperationsLive.pipe(
	Layer.provideMerge(FoldMarks.layer),
	Layer.provideMerge(dependencies),
	Layer.provide(BunFileSystem.layer),
	Layer.provide(
		makeAppConfigLayer({
			fileStorage: { localTempDir: `${tmpdir()}/ryot-restore-atomic-${crypto.randomUUID()}` },
		}),
	),
);

const prepare = Effect.fnUntraced(function* (scenario: Scenario) {
	const database = yield* DatabaseSession;
	const userId = UserId.make(yield* randomUuid);
	yield* database.run((db) =>
		db.insert(user).values({ id: userId, name: "Before restore", email: `${userId}@example.test` }),
	);
	const repository = yield* BackupsRepository;
	const run = yield* repository.createRun({ userId, kind: "restore" });
	const payload = { userId, runId: run.id, uploadToken: "upload-token" };
	yield* repository.markRunRunning({ ...payload, progress: 5 });
	yield* (yield* RestoreDatabaseHarness).configure(scenario);
	return payload;
});

layer(Layer.provideMerge(operationsLayer, BunCrypto.layerSecureRandom))((test) => {
	test.effect(
		"commits historical data and completion before unavailable cleanup or replay",
		() =>
			Effect.gen(function* () {
				const payload = yield* prepare("success");
				const repository = yield* BackupsRepository;
				const operations = yield* RestoreBackupOperations;
				const database = yield* DatabaseSession;
				yield* repository.updateProgress({ ...payload, progress: 90 });
				yield* operations.restore(payload, archiveLocator);
				const [restored] = yield* database.run((db) =>
					db.select().from(user).where(eq(user.id, payload.userId)),
				);
				expect(restored).toMatchObject(profile);
				const completed = yield* repository.getRunById(payload);
				expect(completed).toMatchObject({ progress: 100, failure: null, status: "completed" });
				expect(completed?.finishedAt).toEqual<unknown>(anyOf(String));
				yield* operations.cleanup(payload, archiveLocator);
				expect(yield* operations.begin(payload)).toBe(false);
				yield* operations.restore(payload, archiveLocator);
				const restoredReminders = yield* database.run((db) =>
					db.select().from(reminder).where(eq(reminder.userId, payload.userId)),
				);
				expect(restoredReminders).toHaveLength(1);
				expect(restoredReminders[0]).toMatchObject({
					dueAt: null,
					entityId: null,
					timezone: null,
					triggerId: null,
					reconcileAt: null,
					processingAt: null,
					parentEntityId: null,
					formatterRunId: null,
					userId: payload.userId,
					state: "needs-scheduling",
					message: "Restored reminder",
					entityTitle: "Retained target",
					createdAt: restoredReminderDate,
					updatedAt: restoredReminderDate,
					id: `${payload.userId}-restored-reminder`,
					originalSchedule: { dueAt: null, timezone: null, mayHaveSent: true, date: "2025-01-01" },
				});
				yield* operations.fail(payload, failure);
				expect(yield* repository.getRunById(payload)).toEqual(completed);
				expect(yield* (yield* RestoreDatabaseHarness).calls).toEqual([
					"open",
					"restore",
					"catalog-invalidated",
					"completion-written",
					"delete",
					"delete",
					"delete",
				]);
			}),
		testTimeout,
	);

	for (const scenario of ["write-failure", "completion-rollback"] as const) {
		test.effect(
			`rolls back historical data and real run completion on ${scenario}`,
			() =>
				Effect.gen(function* () {
					const payload = yield* prepare(scenario);
					const operations = yield* RestoreBackupOperations;
					yield* operations.restore(payload, archiveLocator).pipe(Effect.flip);
					const database = yield* DatabaseSession;
					const [unchanged] = yield* database.run((db) =>
						db.select().from(user).where(eq(user.id, payload.userId)),
					);
					expect(unchanged?.name).toBe("Before restore");
					expect(
						yield* database.run((db) =>
							db.select().from(reminder).where(eq(reminder.userId, payload.userId)),
						),
					).toHaveLength(0);
					const repository = yield* BackupsRepository;
					expect(yield* repository.getRunById(payload)).toMatchObject({
						progress: 5,
						finishedAt: null,
						status: "running",
					});
					expect(yield* (yield* RestoreDatabaseHarness).calls).toEqual(
						scenario === "write-failure"
							? ["open", "restore"]
							: ["open", "restore", "catalog-invalidated", "completion-written"],
					);
					yield* operations.fail(payload, failure);
					expect(yield* repository.getRunById(payload)).toMatchObject({ status: "failed" });
				}),
			testTimeout,
		);
	}

	for (const scenario of ["commit-error", "commit-deadlock"] as const) {
		test.effect(
			`resolves ${scenario} from completed status without retrying or failing`,
			() =>
				Effect.gen(function* () {
					const payload = yield* prepare(scenario);
					yield* (yield* RestoreBackupOperations).restore(payload, archiveLocator);
					expect(yield* (yield* BackupsRepository).getRunById(payload)).toMatchObject({
						progress: 100,
						status: "completed",
					});
					const database = yield* DatabaseSession;
					const restoredReminders = yield* database.run((db) =>
						db.select().from(reminder).where(eq(reminder.userId, payload.userId)),
					);
					expect(restoredReminders).toHaveLength(1);
					expect(restoredReminders[0]).toMatchObject({
						dueAt: null,
						entityId: null,
						timezone: null,
						triggerId: null,
						reconcileAt: null,
						processingAt: null,
						parentEntityId: null,
						formatterRunId: null,
						userId: payload.userId,
						state: "needs-scheduling",
						message: "Restored reminder",
						entityTitle: "Retained target",
						createdAt: restoredReminderDate,
						updatedAt: restoredReminderDate,
						id: `${payload.userId}-restored-reminder`,
						originalSchedule: {
							dueAt: null,
							timezone: null,
							mayHaveSent: true,
							date: "2025-01-01",
						},
					});
					expect(yield* (yield* RestoreDatabaseHarness).calls).toEqual([
						"open",
						"restore",
						"catalog-invalidated",
						"completion-written",
						"commit-unacknowledged",
					]);
				}),
			testTimeout,
		);
	}

	test.effect(
		"replays completed data after interruption between commit and acknowledgement",
		() =>
			Effect.gen(function* () {
				const payload = yield* prepare("commit-interrupt");
				const operations = yield* RestoreBackupOperations;
				const fiber = yield* operations.restore(payload, archiveLocator).pipe(Effect.forkChild);
				yield* (yield* RestoreDatabaseHarness).committed;
				yield* Fiber.interrupt(fiber);
				expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true);
				expect(yield* (yield* BackupsRepository).getRunById(payload)).toMatchObject({
					progress: 100,
					status: "completed",
				});
				expect(yield* operations.begin(payload)).toBe(false);
				yield* operations.restore(payload, archiveLocator);
				const database = yield* DatabaseSession;
				const restoredReminders = yield* database.run((db) =>
					db.select().from(reminder).where(eq(reminder.userId, payload.userId)),
				);
				expect(restoredReminders).toHaveLength(1);
				expect(restoredReminders[0]).toMatchObject({
					dueAt: null,
					entityId: null,
					timezone: null,
					triggerId: null,
					reconcileAt: null,
					processingAt: null,
					parentEntityId: null,
					formatterRunId: null,
					userId: payload.userId,
					state: "needs-scheduling",
					message: "Restored reminder",
					entityTitle: "Retained target",
					createdAt: restoredReminderDate,
					updatedAt: restoredReminderDate,
					id: `${payload.userId}-restored-reminder`,
					originalSchedule: { dueAt: null, timezone: null, mayHaveSent: true, date: "2025-01-01" },
				});
				expect(yield* (yield* RestoreDatabaseHarness).calls).toEqual([
					"open",
					"restore",
					"catalog-invalidated",
					"completion-written",
					"commit-unacknowledged",
				]);
			}),
		testTimeout,
	);

	test.effect(
		"retries a rolled-back deadlock and commits data with real completion once",
		() =>
			Effect.gen(function* () {
				const payload = yield* prepare("deadlock");
				yield* (yield* RestoreBackupOperations).restore(payload, archiveLocator);
				expect(yield* (yield* BackupsRepository).getRunById(payload)).toMatchObject({
					progress: 100,
					status: "completed",
				});
				const database = yield* DatabaseSession;
				const restoredReminders = yield* database.run((db) =>
					db.select().from(reminder).where(eq(reminder.userId, payload.userId)),
				);
				expect(restoredReminders).toHaveLength(1);
				expect(restoredReminders[0]).toMatchObject({
					dueAt: null,
					entityId: null,
					timezone: null,
					triggerId: null,
					reconcileAt: null,
					processingAt: null,
					parentEntityId: null,
					formatterRunId: null,
					userId: payload.userId,
					state: "needs-scheduling",
					message: "Restored reminder",
					entityTitle: "Retained target",
					createdAt: restoredReminderDate,
					updatedAt: restoredReminderDate,
					id: `${payload.userId}-restored-reminder`,
					originalSchedule: { dueAt: null, timezone: null, mayHaveSent: true, date: "2025-01-01" },
				});
				expect(yield* (yield* RestoreDatabaseHarness).calls).toEqual([
					"open",
					"restore",
					"restore",
					"catalog-invalidated",
					"completion-written",
				]);
			}),
		testTimeout,
	);
});
