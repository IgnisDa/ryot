import { DbError } from "@ryot-io/contract/errors";
import { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type {
	UserLifecycleOperation,
	UserLifecycleOperationFailure,
	UserLifecycleOperationKind,
	UserResetResult,
} from "@ryot-io/contract/modules/instance-admin/user-lifecycle";
import { UserId } from "@ryot-io/contract/schema/brands";
import { and, desc, eq, inArray, isNotNull, notExists, or } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Schema } from "effect";

import { ImportsRepository } from "#modules/imports/repository";
import { DatabaseSession } from "#platform/db/session";
import {
	assistantConsent,
	assistantConversation,
	assistantProvider,
} from "#schema/tables/assistant";
import * as authSchema from "#schema/tables/auth";
import * as automationSchema from "#schema/tables/automations";
import * as backupSchema from "#schema/tables/backups";
import * as coreSchema from "#schema/tables/core";
import { idempotencyKey } from "#schema/tables/mutations";
import * as scriptRunSchema from "#schema/tables/script-runs";
import * as uploadSchema from "#schema/tables/uploads";
import * as lifecycleSchema from "#schema/tables/user-lifecycle";
import { workflowExecution } from "#schema/tables/workflow-executions";

const LifecycleMetadata = Schema.Struct({
	usesLocalAuth: Schema.Boolean,
	recreatedAccountId: Schema.String,
	locators: Schema.Array(ManagedAssetLocator),
	accounts: Schema.Array(Schema.Struct({ accountId: Schema.String, providerId: Schema.String })),
	user: Schema.Struct({
		id: UserId,
		name: Schema.String,
		email: Schema.String,
		emailVerified: Schema.Boolean,
		disabledAt: Schema.NullOr(Schema.String),
	}),
});
type LifecycleMetadata = typeof LifecycleMetadata.Type;

type OperationRow = typeof lifecycleSchema.userLifecycleOperation.$inferSelect;

const toOperation = (row: OperationRow): UserLifecycleOperation => ({
	id: row.id,
	kind: row.kind,
	status: row.status,
	failure: row.failure,
	userId: UserId.make(row.userId),
	resetResult: row.resetResult ?? null,
	createdAt: row.createdAt.toISOString(),
	startedAt: row.startedAt?.toISOString() ?? null,
	finishedAt: row.finishedAt?.toISOString() ?? null,
});

const decodeMetadata = (value: unknown) =>
	Schema.decodeUnknownEffect(LifecycleMetadata)(value).pipe(
		Effect.mapError(
			(error) => new DbError({ message: `Invalid user lifecycle metadata: ${String(error)}` }),
		),
	);

const toInternal = (row: OperationRow) =>
	Effect.map(decodeMetadata(row.metadata), (metadata) => ({
		metadata,
		operation: toOperation(row),
		databaseCleanupCompletedAt: row.databaseCleanupCompletedAt,
	}));

const activeStatus = inArray(lifecycleSchema.userLifecycleOperation.status, ["pending", "running"]);

export class UserLifecycleRepository extends Context.Service<UserLifecycleRepository>()(
	"@ryot-io/kernel-backend/modules/accounts/lifecycle/repository/UserLifecycleRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const imports = yield* ImportsRepository;
			const deleteUserData = Effect.fn("UserLifecycleRepository.deleteUserData")(function* (
				userId: UserId,
			) {
				yield* database.run((db) =>
					db
						.select({ id: authSchema.user.id })
						.from(authSchema.user)
						.where(eq(authSchema.user.id, userId))
						.for("update"),
				);
				yield* database.acquireUserWriteLock(userId);
				yield* database.run((db) =>
					db.delete(idempotencyKey).where(eq(idempotencyKey.userId, userId)),
				);
				// Their identities are deterministic, and a reset account must be able to run them again.
				yield* database.run((db) =>
					db.delete(workflowExecution).where(eq(workflowExecution.accountUserId, userId)),
				);
				yield* database.run((db) =>
					db.delete(assistantConversation).where(eq(assistantConversation.userId, userId)),
				);
				yield* database.run((db) =>
					db.delete(assistantConsent).where(eq(assistantConsent.userId, userId)),
				);
				yield* database.run((db) =>
					db.delete(assistantProvider).where(eq(assistantProvider.userId, userId)),
				);

				yield* imports.assertPayloadsReleased({ userId });
				yield* database.run((db) =>
					Effect.gen(function* () {
						const privatePluginIds = db
							.select({ id: coreSchema.plugin.id })
							.from(coreSchema.plugin)
							.where(eq(coreSchema.plugin.ownerId, userId));
						const ownedRun = or(
							eq(scriptRunSchema.scriptRun.executionUserId, userId),
							inArray(scriptRunSchema.scriptRun.pluginId, privatePluginIds),
						);
						const [scopedTriggers, recipientTriggers, runTriggers] = yield* Effect.all([
							db
								.select({ id: automationSchema.automationTrigger.id })
								.from(automationSchema.automationTrigger)
								.where(eq(automationSchema.automationTrigger.scopeUserId, userId)),
							db
								.select({ id: automationSchema.automationTriggerRecipient.triggerId })
								.from(automationSchema.automationTriggerRecipient)
								.where(eq(automationSchema.automationTriggerRecipient.userId, userId)),
							db
								.select({ id: scriptRunSchema.scriptRun.triggerId })
								.from(scriptRunSchema.scriptRun)
								.where(ownedRun),
						]);
						const triggerIds = [
							...new Set(
								[...scopedTriggers, ...recipientTriggers, ...runTriggers].flatMap(({ id }) =>
									id === null ? [] : [id],
								),
							),
						];

						yield* db.delete(scriptRunSchema.scriptRun).where(ownedRun);
						yield* db
							.delete(automationSchema.automationTriggerRecipient)
							.where(eq(automationSchema.automationTriggerRecipient.userId, userId));
						yield* db
							.update(automationSchema.automationTrigger)
							.set({ scopeUserId: null })
							.where(eq(automationSchema.automationTrigger.scopeUserId, userId));

						const installationIds = db
							.select({ id: coreSchema.pluginInstallation.id })
							.from(coreSchema.pluginInstallation)
							.where(eq(coreSchema.pluginInstallation.userId, userId));
						yield* db
							.delete(coreSchema.sandboxWorkflowReference)
							.where(
								or(
									inArray(
										coreSchema.sandboxWorkflowReference.scriptId,
										db
											.select({ id: coreSchema.sandboxScript.id })
											.from(coreSchema.sandboxScript)
											.innerJoin(
												coreSchema.pluginRevision,
												eq(coreSchema.pluginRevision.id, coreSchema.sandboxScript.pluginRevisionId),
											)
											.where(inArray(coreSchema.pluginRevision.pluginId, privatePluginIds)),
									),
									inArray(
										coreSchema.sandboxWorkflowReference.pluginInstallationId,
										installationIds,
									),
								),
							);
						yield* db.delete(authSchema.user).where(eq(authSchema.user.id, userId));

						if (triggerIds.length > 0) {
							yield* db
								.delete(automationSchema.automationTrigger)
								.where(
									and(
										inArray(automationSchema.automationTrigger.id, triggerIds),
										notExists(
											db
												.select({ id: scriptRunSchema.scriptRun.id })
												.from(scriptRunSchema.scriptRun)
												.where(
													eq(
														scriptRunSchema.scriptRun.triggerId,
														automationSchema.automationTrigger.id,
													),
												),
										),
										notExists(
											db
												.select({ userId: automationSchema.automationTriggerRecipient.userId })
												.from(automationSchema.automationTriggerRecipient)
												.where(
													eq(
														automationSchema.automationTriggerRecipient.triggerId,
														automationSchema.automationTrigger.id,
													),
												),
										),
									),
								);
						}
					}),
				);
			});

			const getActiveByUserId = Effect.fn("UserLifecycleRepository.getActiveByUserId")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select()
						.from(lifecycleSchema.userLifecycleOperation)
						.where(and(eq(lifecycleSchema.userLifecycleOperation.userId, userId), activeStatus))
						.limit(1),
				);
				return row ? yield* toInternal(row) : null;
			});

			const getInternalById = Effect.fn("UserLifecycleRepository.getInternalById")(function* (
				operationId: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select()
						.from(lifecycleSchema.userLifecycleOperation)
						.where(eq(lifecycleSchema.userLifecycleOperation.id, operationId))
						.limit(1),
				);
				return row && row.status !== "completed" ? yield* toInternal(row) : null;
			});

			const sessionCreatedAt = Effect.fn("UserLifecycleRepository.sessionCreatedAt")(function* (
				userId: UserId,
				sessionId: string,
			) {
				const table = authSchema.session;
				const [row] = yield* database.run((db) =>
					db
						.select({
							createdAt: table.createdAt,
							expiresAt: table.expiresAt,
							impersonation: table.impersonationExpiresAt,
						})
						.from(table)
						.where(and(eq(table.id, sessionId), eq(table.userId, userId))),
				);
				return row;
			});
			const deletionStatus = Effect.fn("UserLifecycleRepository.deletionStatus")(function* (
				operationId: string,
			) {
				const table = lifecycleSchema.userLifecycleOperation;
				const [row] = yield* database.run((db) =>
					db
						.select({ status: table.status })
						.from(table)
						.where(and(eq(table.id, operationId), eq(table.kind, "delete"))),
				);
				return { status: row?.status ?? null };
			});

			const completedDeletion = Effect.fn("UserLifecycleRepository.completedDeletion")(function* (
				userId: UserId,
			) {
				const table = lifecycleSchema.userLifecycleOperation;
				const [row] = yield* database.run((db) =>
					db
						.select({ operationId: table.id })
						.from(table)
						.where(
							and(
								eq(table.userId, userId),
								eq(table.kind, "delete"),
								eq(table.status, "completed"),
							),
						)
						.limit(1),
				);
				return row;
			});

			const loadPreparationForUpdate = Effect.fn(
				"UserLifecycleRepository.loadPreparationForUpdate",
			)(function* (userId: UserId, kind: UserLifecycleOperationKind) {
				yield* database.run((db) =>
					db
						.select({ id: authSchema.user.id })
						.from(authSchema.user)
						.where(eq(authSchema.user.id, userId))
						.for("update"),
				);
				yield* database.acquireUserWriteLock(userId);
				const active = yield* getActiveByUserId(userId);
				if (active) {
					return { active, retryable: null, metadata: active.metadata };
				}

				const [failed] = yield* database.run((db) =>
					db
						.select()
						.from(lifecycleSchema.userLifecycleOperation)
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.userId, userId),
								eq(lifecycleSchema.userLifecycleOperation.kind, kind),
								eq(lifecycleSchema.userLifecycleOperation.status, "failed"),
							),
						)
						.orderBy(desc(lifecycleSchema.userLifecycleOperation.createdAt))
						.limit(1),
				);
				if (failed) {
					const retryable = yield* toInternal(failed);
					return { retryable, active: null, metadata: retryable.metadata };
				}

				const [user] = yield* database.run((db) =>
					db
						.select({
							id: authSchema.user.id,
							name: authSchema.user.name,
							email: authSchema.user.email,
							disabledAt: authSchema.user.disabledAt,
							emailVerified: authSchema.user.emailVerified,
						})
						.from(authSchema.user)
						.where(eq(authSchema.user.id, userId)),
				);
				if (!user) {
					return null;
				}

				const [accounts, assets, uploads, backupArtifacts] = yield* Effect.all([
					database.run((db) =>
						db
							.select({
								accountId: authSchema.account.accountId,
								providerId: authSchema.account.providerId,
							})
							.from(authSchema.account)
							.where(eq(authSchema.account.userId, userId)),
					),
					database.run((db) =>
						db
							.select({
								key: uploadSchema.managedAsset.key,
								type: uploadSchema.managedAsset.provider,
							})
							.from(uploadSchema.managedAsset)
							.where(eq(uploadSchema.managedAsset.ownerUserId, userId)),
					),
					database.run((db) =>
						db
							.select({
								key: uploadSchema.uploadIntent.objectKey,
								type: uploadSchema.uploadIntent.provider,
							})
							.from(uploadSchema.uploadIntent)
							.where(eq(uploadSchema.uploadIntent.userId, userId)),
					),
					database.run((db) =>
						db
							.select({
								key: backupSchema.backupRun.artifactKey,
								type: backupSchema.backupRun.artifactProvider,
							})
							.from(backupSchema.backupRun)
							.where(
								and(
									eq(backupSchema.backupRun.userId, userId),
									isNotNull(backupSchema.backupRun.artifactKey),
									isNotNull(backupSchema.backupRun.artifactProvider),
								),
							),
					),
				]);
				const locators = new Map<string, ManagedAssetLocator>();
				for (const { reservation } of yield* imports.listPayloadReservations({ userId })) {
					const locator = yield* Schema.decodeEffect(Schema.fromJsonString(ManagedAssetLocator))(
						reservation.payload.locator,
					).pipe(
						Effect.mapError(
							() => new DbError({ message: "Invalid retained ingestion payload locator" }),
						),
					);
					locators.set(`${locator.type}\0${locator.key}`, locator);
				}
				for (const locator of [...assets, ...uploads, ...backupArtifacts]) {
					if (locator.key !== null && locator.type !== null) {
						locators.set(`${locator.type}\0${locator.key}`, {
							key: locator.key,
							type: locator.type,
						});
					}
				}

				return {
					active: null,
					retryable: null,
					metadata: {
						accounts,
						locators: [...locators.values()],
						user: {
							...user,
							id: UserId.make(user.id),
							disabledAt: user.disabledAt?.toISOString() ?? null,
						},
					},
				};
			});

			const create = Effect.fn("UserLifecycleRepository.create")(function* (input: {
				id: string;
				userId: UserId;
				metadata: LifecycleMetadata;
				kind: UserLifecycleOperationKind;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.insert(lifecycleSchema.userLifecycleOperation)
						.values({ ...input, status: "pending" })
						.returning(),
				);
				const retiringAt = yield* DateTime.nowAsDate;
				yield* database.run((db) =>
					db
						.update(authSchema.user)
						.set({ retiringAt })
						.where(eq(authSchema.user.id, input.userId)),
				);
				return row
					? yield* toInternal(row)
					: yield* new DbError({ message: "Lifecycle operation was not inserted" });
			});

			const reactivateFailed = Effect.fn("UserLifecycleRepository.reactivateFailed")(function* (
				operationId: string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.update(lifecycleSchema.userLifecycleOperation)
						.set({ finishedAt: null, status: "pending" })
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.id, operationId),
								eq(lifecycleSchema.userLifecycleOperation.status, "failed"),
							),
						)
						.returning(),
				);
				return row ? yield* toInternal(row) : null;
			});

			const markRunning = Effect.fn("UserLifecycleRepository.markRunning")(function* (
				operationId: string,
			) {
				const now = yield* DateTime.nowAsDate;
				yield* database.run((db) =>
					db
						.update(lifecycleSchema.userLifecycleOperation)
						.set({ startedAt: now, status: "running" })
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.id, operationId),
								eq(lifecycleSchema.userLifecycleOperation.status, "pending"),
							),
						),
				);
				return yield* getInternalById(operationId);
			});

			const markDatabaseCleanupCompleted = Effect.fn(
				"UserLifecycleRepository.markDatabaseCleanupCompleted",
			)(function* (operationId: string) {
				const now = yield* DateTime.nowAsDate;
				yield* database.run((db) =>
					db
						.update(lifecycleSchema.userLifecycleOperation)
						.set({ databaseCleanupCompletedAt: now })
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.id, operationId),
								eq(lifecycleSchema.userLifecycleOperation.status, "running"),
							),
						),
				);
			});

			const markCompleted = Effect.fn("UserLifecycleRepository.markCompleted")(function* (
				operationId: string,
				resetResult: null | UserResetResult,
			) {
				const now = yield* DateTime.nowAsDate;
				const [completed] = yield* database.run((db) =>
					db
						.update(lifecycleSchema.userLifecycleOperation)
						.set({
							failure: null,
							finishedAt: now,
							status: "completed",
							resetResult: resetResult ?? null,
						})
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.id, operationId),
								eq(lifecycleSchema.userLifecycleOperation.status, "running"),
							),
						)
						.returning({ userId: lifecycleSchema.userLifecycleOperation.userId }),
				);
				if (completed && resetResult === null) {
					const table = lifecycleSchema.userLifecycleOperation;
					yield* database.run((db) =>
						db
							.update(table)
							.set({ metadata: {}, resetResult: null })
							.where(and(eq(table.userId, completed.userId), eq(table.status, "completed"))),
					);
				}
				if (completed && resetResult !== null) {
					const [enabled] = yield* database.run((db) =>
						db
							.update(authSchema.user)
							.set({ updatedAt: now, disabledAt: null })
							.where(eq(authSchema.user.id, completed.userId))
							.returning({ id: authSchema.user.id }),
					);
					if (!enabled) {
						return yield* new DbError({ message: "Reset user was not available for completion" });
					}
				}
				return undefined;
			});

			const markFailed = Effect.fn("UserLifecycleRepository.markFailed")(function* (
				operationId: string,
				failure: UserLifecycleOperationFailure,
			) {
				const now = yield* DateTime.nowAsDate;
				yield* database.run((db) =>
					db
						.update(lifecycleSchema.userLifecycleOperation)
						.set({ failure, finishedAt: now, status: "failed" })
						.where(
							and(
								eq(lifecycleSchema.userLifecycleOperation.id, operationId),
								inArray(lifecycleSchema.userLifecycleOperation.status, ["pending", "running"]),
							),
						),
				);
			});

			const loadRecreatedIdentity = Effect.fn("UserLifecycleRepository.loadRecreatedIdentity")(
				function* (userId: UserId) {
					const [user] = yield* database.run((db) =>
						db
							.select({ id: authSchema.user.id, email: authSchema.user.email })
							.from(authSchema.user)
							.where(eq(authSchema.user.id, userId))
							.limit(1),
					);
					if (!user) {
						return null;
					}
					const accounts = yield* database.run((db) =>
						db
							.select({
								accountId: authSchema.account.accountId,
								providerId: authSchema.account.providerId,
							})
							.from(authSchema.account)
							.where(eq(authSchema.account.userId, userId)),
					);
					return { user, accounts };
				},
			);

			return {
				create,
				markFailed,
				markRunning,
				markCompleted,
				deleteUserData,
				deletionStatus,
				getInternalById,
				reactivateFailed,
				sessionCreatedAt,
				completedDeletion,
				loadRecreatedIdentity,
				loadPreparationForUpdate,
				markDatabaseCleanupCompleted,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(ImportsRepository.layer),
	);
}
