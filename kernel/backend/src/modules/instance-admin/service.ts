import { UserId } from "@ryot-io/contract/schema/brands";
import {
	InstanceAdminInternalFailure,
	InstanceAdminNotFound,
	InstanceAdminRequestFailure,
	type ProvisionUserBody,
} from "@ryot-io/instance-contract/account-admin";
import { Context, DateTime, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { AuthService } from "#modules/accounts/auth/service";
import { classifyAuthState } from "#modules/accounts/lifecycle/auth-state";
import { UserLifecycleService } from "#modules/accounts/lifecycle/service";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { InstanceAdminRepository } from "./repository";

export const checkResetEligibility = (authState: ReturnType<typeof classifyAuthState>) => {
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
			const repository = yield* InstanceAdminRepository;
			const lifecycle = yield* UserLifecycleService;
			const {
				createAuthUser,
				linkAuthAccount,
				deleteUserSessions,
				updateAuthUserDisabled,
				startUserImpersonation,
				requestPasswordResetLink,
			} = yield* AuthService;

			const provisionUser = Effect.fn("InstanceAdminService.provisionUser")(function* (
				input: ProvisionUserBody,
			) {
				const existing = yield* repository.findUserIdByEmail(input.email);

				if (existing) {
					return yield* new InstanceAdminRequestFailure({
						reason: { email: input.email, code: "user-already-exists" },
					});
				}

				const userId = UserId.make(yield* random.uuidV4());

				yield* createAuthUser({
					id: userId,
					name: input.name,
					email: input.email,
					emailVerified: true,
				});

				if (input.provider === "oidc") {
					yield* linkAuthAccount({
						userId,
						providerId: "oidc",
						id: yield* random.uuidV4(),
						accountId: input.oidcIssuerId,
					});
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

						if (!user) {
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
