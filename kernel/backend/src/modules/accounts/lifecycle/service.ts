import type { UserLifecycleOperationKind } from "@ryot-io/contract/modules/instance-admin/user-lifecycle";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import {
	isFirstPartyCredential,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import type { UserId } from "@ryot-io/contract/schema/brands";
import {
	InstanceAdminInternalFailure,
	InstanceAdminNotFound,
	InstanceAdminRequestFailure,
} from "@ryot-io/instance-contract/account-admin";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { AuthService } from "#modules/accounts/auth/service";
import { AppConfig } from "#platform/config/service";
import { mapDatabaseErrors } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { TransientValues } from "#platform/transient-values";

import { classifyAuthState } from "./auth-state";
import { UserLifecycleRepository } from "./repository";

const deletionPurpose = (userId: UserId) => "account-deletion\0" + userId;

export const UserLifecycleJob = makeJobKind("user-lifecycle", {
	concurrency: 2,
	payload: Schema.Struct({ operationId: Schema.String }),
});

type Preparation = NonNullable<
	Effect.Success<ReturnType<UserLifecycleRepository["Service"]["loadPreparationForUpdate"]>>
>;

export class UserLifecycleService extends Context.Service<UserLifecycleService>()(
	"@ryot-io/kernel-backend/modules/accounts/lifecycle/service/UserLifecycleService",
	{
		make: Effect.gen(function* () {
			const signer = yield* HmacSigner;

			const tickets = yield* TransientValues;
			const random = yield* SecureRandom.SecureRandom;
			const auth = yield* AuthService;
			const config = yield* AppConfig;
			const database = yield* DatabaseSession;
			const jobs = yield* JobQueue;
			const repository = yield* UserLifecycleRepository;

			const revokeAccess = Effect.fnUntraced(function* (userId: UserId, disabledAt: null | string) {
				const updatedAt = yield* DateTime.nowAsDate;
				yield* auth.updateAuthUserDisabled(userId, {
					updatedAt,
					disabledAt:
						disabledAt === null ? updatedAt : DateTime.toDate(DateTime.makeUnsafe(disabledAt)),
				});
				yield* auth.deleteUserSessions(userId);
				yield* auth.revokeUserOAuthTokens(userId);
				yield* auth.revokePasswordResetLinks(userId);
			});

			const open = Effect.fnUntraced(function* (
				userId: UserId,
				kind: UserLifecycleOperationKind,
				preparation: Preparation,
			) {
				if (preparation.retryable) {
					return (
						(yield* repository.reactivateFailed(preparation.retryable.operation.id)) ??
						(yield* new InstanceAdminInternalFailure({
							reason: { code: "lifecycle-state-conflict" },
						}))
					);
				}

				const authState = classifyAuthState(preparation.metadata.accounts);
				if (kind === "reset" && authState === "mixed") {
					return yield* new InstanceAdminRequestFailure({
						reason: { code: "mixed-auth-reset-unsupported" },
					});
				}
				const usesLocalAuth = authState === "credential" || authState === "none";
				if (kind === "reset" && usesLocalAuth && config.users.disableLocalAuth) {
					return yield* new InstanceAdminRequestFailure({
						reason: { code: "local-auth-disabled" },
					});
				}

				return yield* repository.create({
					kind,
					userId,
					id: yield* random.uuidV4(),
					metadata: {
						...preparation.metadata,
						usesLocalAuth,
						recreatedAccountId: yield* random.uuidV4(),
					},
				});
			});

			const request = Effect.fn("UserLifecycleService.request")(function* (
				userId: UserId,
				kind: UserLifecycleOperationKind,
			) {
				const requested = yield* mapDatabaseErrors(
					database
						.transaction(
							Effect.gen(function* () {
								const preparation = yield* repository.loadPreparationForUpdate(userId, kind);
								if (!preparation) {
									if (kind === "delete") {
										const prior = yield* repository.completedDeletion(userId);
										if (prior) {
											return prior;
										}
									}
									return yield* new InstanceAdminNotFound({
										reason: { userId, code: "user-not-found" },
									});
								}
								if (preparation.active) {
									if (preparation.active.operation.kind !== kind) {
										return yield* new InstanceAdminInternalFailure({
											reason: { code: "lifecycle-state-conflict" },
										});
									}
									return preparation.active;
								}
								const opened = yield* open(userId, kind, preparation);
								yield* revokeAccess(userId, preparation.metadata.user.disabledAt);
								return opened;
							}).pipe(
								Effect.tap((result) =>
									"operation" in result
										? jobs.enqueue(
												UserLifecycleJob,
												{ operationId: result.operation.id },
												{ key: result.operation.id },
											)
										: Effect.void,
								),
							),
						)
						.pipe(Effect.catchTag("SchemaError", Effect.die)),
				);
				return "operation" in requested ? { operationId: requested.operation.id } : requested;
			});

			return {
				deletionStatus: repository.deletionStatus,
				resetUser: (userId: UserId) => request(userId, "reset"),
				deleteUser: (userId: UserId) => request(userId, "delete"),
				resolveDeletionTicket: (ticket: string) =>
					tickets.get("account-delete:" + ticket).pipe(Effect.map((userId) => ({ userId }))),
				deletionProof: (userId: UserId, authorization: AuthorizationContext) =>
					authorization.accessClass === "standard" &&
					!authorization.impersonation &&
					isFirstPartyCredential(authorization.credential)
						? signer.sign(deletionPurpose(userId))
						: Effect.succeed(null),
				checkDeletion: Effect.fn("UserLifecycleService.checkDeletion")(function* (
					userId: UserId,
					proof: string,
				) {
					if (!(yield* signer.verify(deletionPurpose(userId), proof))) {
						return false;
					}
					return (yield* repository.completedDeletion(userId)) !== undefined;
				}),
				selfDeletion: Effect.fn("UserLifecycleService.selfDeletion")(function* (
					userId: UserId,
					authorization: AuthorizationContext,
					confirm: boolean,
				) {
					const { credential } = authorization;
					if (
						authorization.accessClass !== "standard" ||
						authorization.impersonation ||
						credential.kind !== "oauth" ||
						!credential.sessionId ||
						(credential.clientId !== OAUTH_WEB_CLIENT_ID &&
							credential.clientId !== OAUTH_NATIVE_CLIENT_ID)
					) {
						return { state: "denied" } as const;
					}
					if (config.server.deployment === "cloud") {
						if (confirm) {
							return { state: "denied" } as const;
						}
						const ticket = yield* random.uuidV4();
						yield* tickets.set("account-delete:" + ticket, userId, "15 minutes");
						return { ticket, state: "cloud" } as const;
					}
					const session = yield* repository.sessionCreatedAt(userId, credential.sessionId);
					const now = (yield* DateTime.nowAsDate).getTime();
					if (
						!session ||
						session.impersonation ||
						session.expiresAt.getTime() <= now ||
						now - session.createdAt.getTime() > 300000
					) {
						return { state: "reauthenticate" } as const;
					}
					if (!confirm) {
						return { state: "ready" } as const;
					}
					yield* request(userId, "delete").pipe(Effect.orDie);
					return { state: "accepted" } as const;
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
