import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { UserId } from "@ryot-app/contract/schema/brands";
import { partialFake } from "@ryot-app/testing/fakes";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Context, Duration, Effect, Layer, Ref } from "effect";
import type { SecureRandom } from "effect/crypto";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { unexpected } from "#lib/domain/logged-rejection";
import { AuthService } from "#modules/accounts/auth/service";
import { UserBootstrap } from "#modules/accounts/provisioning/bootstrap";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { ImportsRepository } from "#modules/imports/repository";
import { AdmittedWorkflowCatalogue } from "#modules/mutations/workflow-catalogue";
import { PluginBootstrapEntities } from "#modules/plugins/installations/bootstrap-entities";
import { ingestionRetirementTestLayer } from "#modules/plugins/packages/ingestion-retirement.test-support";
import { DatabaseSession } from "#platform/db/session";
import { deleteFailed } from "#platform/storage/errors";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { testPgClientLayer } from "#testing/database";
import {
	databaseLayer,
	deferredCompletionsTestLayer,
	workflowAccountsTestLayer,
} from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import {
	runUserLifecycleJob,
	UserLifecycleJobOperations,
	UserLifecycleJobOperationsLive,
} from "./job";
import { UserLifecycleRepository } from "./repository";
import { UserLifecycleJob } from "./service";

const userId = UserId.make("user-1");
const payload = { operationId: "operation-1" };

type OperationRecorder = {
	readonly record: (call: string) => Effect.Effect<void>;
	readonly recordFailure: (failure: unknown) => Effect.Effect<void>;
};

class RecordedJobOperations extends Context.Service<
	RecordedJobOperations,
	{
		readonly calls: Effect.Effect<ReadonlyArray<string>>;
		readonly failures: Effect.Effect<ReadonlyArray<unknown>>;
	}
>()(
	"@ryot-app/kernel-backend/modules/accounts/lifecycle/job.integration.test/RecordedJobOperations",
) {}

const scriptedOperationsLayer = (
	operations: (recorder: OperationRecorder) => Effect.Effect<UserLifecycleJobOperations["Service"]>,
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const calls = yield* Ref.make<ReadonlyArray<string>>([]);
			const failures = yield* Ref.make<ReadonlyArray<unknown>>([]);
			const scripted = yield* operations({
				record: (call) => Ref.update(calls, (all) => [...all, call]),
				recordFailure: (failure) => Ref.update(failures, (all) => [...all, failure]),
			});
			return Layer.mergeAll(
				Layer.mock(UserLifecycleJobOperations, scripted),
				Layer.succeed(RecordedJobOperations, {
					calls: Ref.get(calls),
					failures: Ref.get(failures),
				}),
			);
		}),
	);

layer(
	scriptedOperationsLayer(({ record }) =>
		Effect.succeed({
			fail: () => record("fail"),
			complete: () => record("complete"),
			cleanupObjects: () => record("objects"),
			purgeApiKeyCaches: () => record("purge"),
			finishResetUser: () => Effect.die("unused"),
			deleteDatabaseUser: () => record("database"),
			recreateResetUser: () => Effect.die("unused"),
			bootstrapResetUser: () => Effect.die("unused"),
			begin: () => record("begin").pipe(Effect.as("delete" as const)),
		}),
	),
)((test) => {
	test.effect(
		"purges API-key caches before it starts and deletes database ownership only after physical cleanup",
		() =>
			Effect.gen(function* () {
				yield* runUserLifecycleJob(payload, { attempt: 1, id: "job-1", final: false });
				expect(yield* (yield* RecordedJobOperations).calls).toEqual([
					"purge",
					"begin",
					"objects",
					"database",
					"complete",
				]);
			}),
		testTimeout,
	);
});

layer(
	scriptedOperationsLayer(({ record }) =>
		Effect.gen(function* () {
			const cleanupAttempts = yield* Ref.make(0);
			return {
				fail: () => record("fail"),
				complete: () => record("complete"),
				purgeApiKeyCaches: () => Effect.void,
				finishResetUser: () => Effect.die("unused"),
				deleteDatabaseUser: () => record("database"),
				recreateResetUser: () => Effect.die("unused"),
				bootstrapResetUser: () => Effect.die("unused"),
				begin: () => Effect.succeed("delete" as const),
				cleanupObjects: () =>
					Ref.updateAndGet(cleanupAttempts, (count) => count + 1).pipe(
						Effect.tap((attempt) => record(`objects-${attempt}`)),
						Effect.flatMap((attempt) => (attempt === 1 ? Effect.fail(unexpected()) : Effect.void)),
					),
			};
		}),
	),
)((test) => {
	test.effect(
		"fails an attempt whose cleanup failed and resumes it on the next attempt",
		() =>
			Effect.gen(function* () {
				const first = yield* Effect.exit(
					runUserLifecycleJob(payload, { attempt: 1, id: "job-1", final: false }),
				);
				expect(first._tag).toBe("Failure");
				yield* runUserLifecycleJob(payload, { attempt: 2, id: "job-1", final: false });
				expect(yield* (yield* RecordedJobOperations).calls).toEqual([
					"objects-1",
					"objects-2",
					"database",
					"complete",
				]);
			}),
		testTimeout,
	);
});

layer(
	scriptedOperationsLayer(({ recordFailure }) =>
		Effect.succeed({
			purgeApiKeyCaches: () => Effect.void,
			complete: () => Effect.die("unused"),
			begin: () => Effect.fail(unexpected()),
			cleanupObjects: () => Effect.die("unused"),
			finishResetUser: () => Effect.die("unused"),
			recreateResetUser: () => Effect.die("unused"),
			bootstrapResetUser: () => Effect.die("unused"),
			deleteDatabaseUser: () => Effect.die("unused"),
			fail: (_operationId, failure) => recordFailure(failure),
		}),
	),
)((test) => {
	test.effect(
		"persists a safe stage failure on the last attempt instead of the internal cause",
		() =>
			Effect.gen(function* () {
				const early = yield* Effect.exit(
					runUserLifecycleJob(payload, { attempt: 1, id: "job-1", final: false }),
				);
				expect(early._tag).toBe("Failure");
				expect(yield* (yield* RecordedJobOperations).failures).toEqual([]);
				yield* runUserLifecycleJob(payload, {
					id: "job-1",
					final: false,
					attempt: UserLifecycleJob.maxAttempts,
				});
				const persisted = (yield* (yield* RecordedJobOperations).failures).at(-1);
				expect(persisted).toEqual({ code: "operation-start-failed" });
				expect(persisted).not.toHaveProperty("message");
			}),
		testTimeout,
	);
});

layer(
	scriptedOperationsLayer(({ record }) =>
		Effect.gen(function* () {
			const purgeAttempts = yield* Ref.make(0);
			return {
				fail: () => record("fail"),
				complete: () => record("complete"),
				cleanupObjects: () => record("objects"),
				finishResetUser: () => Effect.die("unused"),
				deleteDatabaseUser: () => record("database"),
				recreateResetUser: () => Effect.die("unused"),
				bootstrapResetUser: () => Effect.die("unused"),
				begin: () => record("begin").pipe(Effect.as("delete" as const)),
				purgeApiKeyCaches: () =>
					Ref.updateAndGet(purgeAttempts, (count) => count + 1).pipe(
						Effect.tap((attempt) => record(`purge-${attempt}`)),
						Effect.flatMap((attempt) => (attempt === 1 ? Effect.fail(unexpected()) : Effect.void)),
					),
			};
		}),
	),
)((test) => {
	test.effect(
		"starts nothing until an attempt purges API-key caches",
		() =>
			Effect.gen(function* () {
				const first = yield* Effect.exit(
					runUserLifecycleJob(payload, { attempt: 1, id: "job-1", final: false }),
				);
				expect(first._tag).toBe("Failure");
				yield* runUserLifecycleJob(payload, { attempt: 2, id: "job-1", final: false });
				expect(yield* (yield* RecordedJobOperations).calls).toEqual([
					"purge-1",
					"purge-2",
					"begin",
					"objects",
					"database",
					"complete",
				]);
			}),
		testTimeout,
	);
});

const resetResult = { userId, resetUrl: null, email: "user@example.com" };

layer(
	scriptedOperationsLayer(({ record }) =>
		Effect.succeed({
			fail: () => Effect.die("unused"),
			purgeApiKeyCaches: () => Effect.void,
			cleanupObjects: () => record("objects"),
			deleteDatabaseUser: () => record("database"),
			begin: () => Effect.succeed("reset" as const),
			bootstrapResetUser: () => record("bootstrap"),
			recreateResetUser: () => record("recreate").pipe(Effect.as(userId)),
			finishResetUser: () => record("finish").pipe(Effect.as(resetResult)),
			complete: (_operationId, completed) =>
				record("complete").pipe(
					Effect.andThen(Effect.sync(() => expect(completed).toEqual(resetResult))),
				),
		}),
	),
)((test) => {
	test.effect(
		"recreates the same reset identity after cleanup",
		() =>
			Effect.gen(function* () {
				yield* runUserLifecycleJob(payload, { attempt: 1, id: "job-1", final: false });
				expect(yield* (yield* RecordedJobOperations).calls).toEqual([
					"objects",
					"database",
					"recreate",
					"bootstrap",
					"finish",
					"complete",
				]);
			}),
		testTimeout,
	);
});

const liveOperationsLayer = <R, E>(dependencies: {
	readonly database: Layer.Layer<DatabaseSession, E>;
	readonly overrides: Layer.Layer<R, never, DatabaseSession | SecureRandom.SecureRandom>;
}) =>
	Layer.provideMerge(
		UserLifecycleJobOperationsLive.pipe(
			Layer.provide(ingestionRetirementTestLayer),
			Layer.provide(EnrichmentRequests.layer.pipe(Layer.provide(deferredCompletionsTestLayer))),
			Layer.provide(Layer.succeed(AdmittedWorkflowCatalogue, Object.freeze([]))),
			Layer.provide(workflowAccountsTestLayer),
			Layer.provide(WorkflowExecutionNotifications.layer),
			Layer.provideMerge(
				Layer.mergeAll(
					Layer.mock(WorkflowEngine)({}),
					Layer.mock(UserBootstrap)({}),
					Layer.mock(PluginBootstrapEntities)({}),
					dependencies.overrides,
				),
			),
			Layer.provideMerge(dependencies.database),
		),
		BunCrypto.layerSecureRandom,
	);

const deleteOperation = {
	databaseCleanupCompletedAt: null,
	operation: {
		userId,
		failure: null,
		finishedAt: null,
		id: "operation-1",
		resetResult: null,
		kind: "delete" as const,
		status: "running" as const,
		createdAt: "2026-08-24T00:00:00.000Z",
		startedAt: "2026-08-24T00:00:01.000Z",
	},
	metadata: {
		accounts: [],
		usesLocalAuth: true,
		recreatedAccountId: "account-1",
		user: {
			id: userId,
			name: "User",
			disabledAt: null,
			emailVerified: true,
			email: "user@example.com",
		},
		locators: [
			{ type: "local" as const, key: "permanent/local.png" },
			{ type: "s3" as const, key: "permanent/s3.png" },
		],
	},
};

class RecordedObjectDeletions extends Context.Service<
	RecordedObjectDeletions,
	{ readonly deleted: Effect.Effect<ReadonlyArray<string>> }
>()(
	"@ryot-app/kernel-backend/modules/accounts/lifecycle/job.integration.test/RecordedObjectDeletions",
) {}

const flakyObjectStorageLayer = Layer.unwrap(
	Effect.gen(function* () {
		const deleted = yield* Ref.make<ReadonlyArray<string>>([]);
		const failed = yield* Ref.make(false);
		return Layer.merge(
			Layer.mock(ObjectStorageService)({
				deleteObject: (locator) =>
					Effect.gen(function* () {
						yield* Ref.update(deleted, (all) => [...all, locator.key]);
						const shouldFail = locator.type === "s3" && !(yield* Ref.getAndSet(failed, true));
						return yield* shouldFail ? Effect.fail(deleteFailed()) : Effect.void;
					}),
			}),
			Layer.succeed(RecordedObjectDeletions, { deleted: Ref.get(deleted) }),
		);
	}),
);

layer(
	liveOperationsLayer({
		database: isolatedDatabaseLayer("lifecycle_object_cleanup"),
		overrides: Layer.mergeAll(
			Layer.mock(AuthService)({ handler: () => Promise.reject(new Error("unused")) }),
			Layer.effect(
				UserLifecycleRepository,
				Effect.map(UserLifecycleRepository.make, (repository) => ({
					...repository,
					getInternalById: () => Effect.succeed(deleteOperation),
				})),
			).pipe(Layer.provide(ImportsRepository.layer)),
			flakyObjectStorageLayer,
		),
	}),
)((test) => {
	test.effect(
		"retains all locators across a partial deletion retry and accepts missing objects",
		() =>
			Effect.gen(function* () {
				const operations = yield* UserLifecycleJobOperations;
				expect((yield* Effect.exit(operations.cleanupObjects("operation-1")))._tag).toBe("Failure");
				yield* operations.cleanupObjects("operation-1");
				expect(yield* (yield* RecordedObjectDeletions).deleted).toEqual([
					"permanent/local.png",
					"permanent/s3.png",
					"permanent/local.png",
					"permanent/s3.png",
				]);
			}),
		testTimeout,
	);
});

const resetOperation = {
	databaseCleanupCompletedAt: new Date("2026-08-24T00:00:01.000Z"),
	metadata: {
		locators: [],
		accounts: [],
		usesLocalAuth: true,
		recreatedAccountId: "account-1",
		user: {
			id: userId,
			name: "User",
			disabledAt: null,
			emailVerified: true,
			email: "user@example.com",
		},
	},
	operation: {
		userId,
		failure: null,
		finishedAt: null,
		id: "operation-1",
		resetResult: null,
		kind: "reset" as const,
		status: "running" as const,
		createdAt: "2026-08-24T00:00:00.000Z",
		startedAt: "2026-08-24T00:00:01.000Z",
	},
};

class RecordedResetIdentity extends Context.Service<
	RecordedResetIdentity,
	{ readonly calls: Effect.Effect<ReadonlyArray<string>> }
>()(
	"@ryot-app/kernel-backend/modules/accounts/lifecycle/job.integration.test/RecordedResetIdentity",
) {}

const resetIdentityLayer = Layer.unwrap(
	Effect.gen(function* () {
		const calls = yield* Ref.make<ReadonlyArray<string>>([]);
		const identityExists = yield* Ref.make(false);
		const record = (call: string) => Ref.update(calls, (all) => [...all, call]);
		return Layer.mergeAll(
			Layer.mock(UserLifecycleRepository)({
				getInternalById: () => Effect.succeed(resetOperation),
				loadRecreatedIdentity: () =>
					Effect.map(Ref.get(identityExists), (exists) =>
						exists ? { accounts: [], user: { id: userId, email: "user@example.com" } } : null,
					),
			}),
			Layer.mock(AuthService)({
				handler: () => Promise.reject(new Error("unused")),
				updateAuthUserDisabled: (_id, data) =>
					record(data.disabledAt === null ? "enabled" : "disabled"),
				requestPasswordResetLink: () =>
					record("reset-link").pipe(
						Effect.as({ email: "user@example.com", resetUrl: "https://example.com/reset" }),
					),
				createAuthUser: (input) =>
					Ref.set(identityExists, true).pipe(
						Effect.andThen(
							record(
								input.disabledAt === null || input.disabledAt === undefined
									? "created-enabled"
									: "created-disabled",
							),
						),
						Effect.as(
							partialFake<Effect.Success<ReturnType<AuthService["Service"]["createAuthUser"]>>>({}),
						),
					),
			}),
			Layer.mock(ObjectStorageService)({}),
			Layer.succeed(RecordedResetIdentity, { calls: Ref.get(calls) }),
		);
	}),
);

const singleConnection = Layer.effect(DatabaseSession, DatabaseSession.make).pipe(
	Layer.provideMerge(testPgClientLayer({ maxConnections: 1, idleTimeout: Duration.infinity })),
);

layer(liveOperationsLayer({ database: singleConnection, overrides: resetIdentityLayer }))(
	(test) => {
		test.effect(
			"keeps a recreated reset user disabled until completion",
			() => {
				const bootstrapCompletedAt = new Date("2026-08-24T00:00:02.000Z");
				return Effect.gen(function* () {
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						db.execute(
							sql`create temporary table "user" (id text primary key, image text, bootstrap_completed_at timestamptz)`,
						),
					);
					yield* session.run((db) =>
						db.execute(
							sql`insert into "user" (id, bootstrap_completed_at) values (${userId}, ${bootstrapCompletedAt})`,
						),
					);
					const operations = yield* UserLifecycleJobOperations;
					expect(yield* operations.recreateResetUser("operation-1")).toBe(userId);
					expect(yield* operations.finishResetUser("operation-1")).toEqual({
						userId,
						email: "user@example.com",
						resetUrl: "https://example.com/reset",
					});
					expect(yield* (yield* RecordedResetIdentity).calls).toEqual([
						"created-disabled",
						"disabled",
						"reset-link",
					]);
				});
			},
			testTimeout,
		);
	},
);

class RecordedCompletionTransaction extends Context.Service<
	RecordedCompletionTransaction,
	{ readonly usedTransaction: Effect.Effect<boolean> }
>()(
	"@ryot-app/kernel-backend/modules/accounts/lifecycle/job.integration.test/RecordedCompletionTransaction",
) {}

const transactionProbeLayer = Layer.unwrap(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const usedTransaction = yield* Ref.make(false);
		return Layer.mergeAll(
			Layer.mock(UserLifecycleRepository)({
				markCompleted: () =>
					session.isTransactionActive.pipe(
						Effect.flatMap((active) => Ref.set(usedTransaction, active)),
						Effect.as(undefined),
					),
			}),
			Layer.mock(AuthService)({ handler: () => Promise.reject(new Error("unused")) }),
			Layer.mock(ObjectStorageService)({}),
			Layer.succeed(RecordedCompletionTransaction, { usedTransaction: Ref.get(usedTransaction) }),
		);
	}),
);

layer(liveOperationsLayer({ database: databaseLayer, overrides: transactionProbeLayer }))(
	(test) => {
		test.effect(
			"uses one database transaction for reset enablement and completion",
			() =>
				Effect.gen(function* () {
					const operations = yield* UserLifecycleJobOperations;
					yield* operations.complete("operation-1", {
						userId,
						email: "user@example.com",
						resetUrl: "https://example.com/reset",
					});
					expect(yield* (yield* RecordedCompletionTransaction).usedTransaction).toBe(true);
				}),
			testTimeout,
		);
	},
);
