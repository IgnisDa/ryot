import { UserId } from "@ryot-io/contract/schema/brands";
import {
	InstanceAdminInternalFailure,
	InstanceAdminNotFound,
	InstanceAdminRequestFailure,
	type ProvisionUserBody,
	type RevokeProvisioningBody,
} from "@ryot-io/instance-contract/account-admin";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Context, DateTime, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { AuthService } from "#modules/accounts/auth/service";
import { classifyAuthState } from "#modules/accounts/lifecycle/auth-state";
import { UserLifecycleService } from "#modules/accounts/lifecycle/service";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { makeInstanceAdminRepository } from "./repository";

const checkResetEligibility = (authState: ReturnType<typeof classifyAuthState>) => {
	if (authState !== "credential" && authState !== "none") {
		return { authState, code: "password-reset-unsupported" } as const;
	}

	return null;
};

export class InstanceAdminService extends Context.Service<InstanceAdminService>()(
	"@ryot-io/kernel-backend/modules/instance-admin/service/InstanceAdminService",
	{
		make: Effect.gen(function* () {
			const definitions = yield* DefinitionRepository;
			const session = yield* DatabaseSession;
			const folds = yield* FoldMarks;
			const random = yield* SecureRandom.SecureRandom;
			const config = yield* AppConfig;
			const repository = yield* makeInstanceAdminRepository;
			const lifecycle = yield* UserLifecycleService;
			const {
				deleteUserSessions,
				createProvisionedUser,
				updateAuthUserDisabled,
				startUserImpersonation,
				requestPasswordResetLink,
			} = yield* AuthService;

			const provisionUser = Effect.fn("InstanceAdminService.provisionUser")(function* (
				input: ProvisionUserBody,
			) {
				const oidcSubject = input.provider === "oidc" ? input.oidcIssuerId : null;
				const request = input.provisioning && {
					ownerId: input.provisioning.ownerId.toLowerCase(),
					requestId: input.provisioning.requestId.toLowerCase(),
					inputHash: sha256Hex(
						stableStringify([input.email, input.name, input.provider, oidcSubject]),
					),
				};
				return yield* session.transaction(
					Effect.gen(function* () {
						if (request) {
							yield* repository.lockProvisioning;
							const receipt = yield* repository.findProvisioningReceipt(request.requestId);
							if (receipt) {
								if (receipt.ownerId !== request.ownerId) {
									return yield* new InstanceAdminRequestFailure({
										reason: { code: "provisioning-conflict" },
									});
								}
								if (receipt.userId === null) {
									return yield* new InstanceAdminRequestFailure({
										reason: { code: "provisioning-cancelled" },
									});
								}
								if (receipt.inputHash !== request.inputHash) {
									return yield* new InstanceAdminRequestFailure({
										reason: { code: "provisioning-conflict" },
									});
								}
								const user = yield* repository.findProvisionedUser(receipt.userId);
								if (!user || user.retiringAt) {
									return yield* new InstanceAdminRequestFailure({
										reason: { code: "user-unavailable" },
									});
								}
								return { userId: UserId.make(receipt.userId) };
							}
							if (yield* repository.hasProvisionedOwner(request.ownerId)) {
								return yield* new InstanceAdminRequestFailure({
									reason: { code: "provisioning-conflict" },
								});
							}
						}
						const userId = UserId.make(yield* random.uuidV4());
						const collision = yield* createProvisionedUser(
							{ id: userId, name: input.name, email: input.email.toLowerCase() },
							oidcSubject === null ? null : { accountId: oidcSubject, id: yield* random.uuidV4() },
						);
						if (collision) {
							return yield* new InstanceAdminRequestFailure({
								reason:
									collision === "user-already-exists"
										? { code: collision, email: input.email }
										: { code: collision },
							});
						}
						if (request) {
							yield* repository.recordProvisioning({ ...request, userId });
						}
						return { userId };
					}),
				);
			});

			const revokeProvisioning = Effect.fn("InstanceAdminService.revokeProvisioning")(function* (
				input: RevokeProvisioningBody,
			) {
				const ownerId = input.ownerId.toLowerCase();
				const requestId = input.requestId.toLowerCase();
				const userId = yield* session.transaction(
					Effect.gen(function* () {
						yield* repository.lockProvisioning;
						const receipt = yield* repository.findProvisioningReceipt(requestId);
						if (!receipt) {
							if (input.disposition === "cancel") {
								yield* repository.recordProvisioning({ ownerId, requestId });
							}
							return null;
						}
						if (receipt.ownerId !== ownerId) {
							return yield* new InstanceAdminRequestFailure({
								reason: { code: "provisioning-conflict" },
							});
						}
						if (receipt.userId === null) {
							return null;
						}
						const id = UserId.make(receipt.userId);
						const user = yield* repository.findUserDisabledState(id);
						if (!user && (yield* repository.hasCompletedDeletion(id))) {
							return null;
						}
						if (!user || user.retiringAt) {
							return yield* new InstanceAdminRequestFailure({
								reason: { code: "user-unavailable" },
							});
						}
						const updatedAt = yield* DateTime.nowAsDate;
						yield* updateAuthUserDisabled(id, {
							updatedAt,
							disabledAt: user.disabledAt ?? updatedAt,
						});
						return id;
					}),
				);
				if (userId) {
					yield* deleteUserSessions(userId);
				}
				return { userId };
			});

			const setUserDisabled = Effect.fn("InstanceAdminService.setUserDisabled")(function* (
				userId: UserId,
				disabled: boolean,
			) {
				yield* session.transaction(
					Effect.gen(function* () {
						const user = yield* repository.findUserDisabledState(userId);

						if (!user || (!disabled && user.retiringAt)) {
							return yield* new InstanceAdminNotFound({
								reason: { userId, code: "user-not-found" },
							});
						}

						const updatedAt = yield* DateTime.nowAsDate;
						const disabledAt = disabled ? (user.disabledAt ?? updatedAt) : null;

						yield* updateAuthUserDisabled(userId, { updatedAt, disabledAt });
						if (!disabled && user.disabledAt !== null) {
							yield* folds
								.queueUserRebuilds(userId)
								.pipe(Effect.catchTag("SchemaError", Effect.die));
						}
						return yield* Effect.void;
					}),
				);

				if (disabled) {
					yield* deleteUserSessions(userId);
				}

				return { id: userId };
			});

			const resetUserPassword = Effect.fn("InstanceAdminService.resetUserPassword")(function* (
				userId: UserId,
			) {
				if (config.users.disableLocalAuth) {
					return yield* new InstanceAdminRequestFailure({
						reason: { code: "local-auth-disabled" },
					});
				}

				const userRow = yield* repository.findUserById(userId);
				const userData = userRow
					? { user: userRow, accounts: yield* repository.listAccountsForUsers([userId]) }
					: null;

				if (!userData) {
					return yield* new InstanceAdminNotFound({ reason: { userId, code: "user-not-found" } });
				}

				const authState = classifyAuthState(userData.accounts);
				const eligibilityError = checkResetEligibility(authState);
				if (eligibilityError) {
					return yield* new InstanceAdminRequestFailure({ reason: eligibilityError });
				}

				return yield* requestPasswordResetLink(userData.user.email).pipe(
					Effect.catchTags({
						InternalError: () =>
							new InstanceAdminInternalFailure({ reason: { code: "password-reset-failed" } }),
						BadRequest: () =>
							new InstanceAdminRequestFailure({ reason: { code: "password-reset-in-progress" } }),
					}),
				);
			});

			return {
				provisionUser,
				setUserDisabled,
				resetUserPassword,
				revokeProvisioning,
				startUserImpersonation,
				resetUser: lifecycle.resetUser,
				deleteUser: lifecycle.deleteUser,
				deletionStatus: lifecycle.deletionStatus,
				resolveDeletionTicket: lifecycle.resolveDeletionTicket,
				setEntitySchemaRefreshInterval: definitions.setEntitySchemaRefreshOverride,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
