import { DbError } from "@ryot-io/contract/errors";
import { avatarPath } from "@ryot-io/contract/modules/account/contract";
import { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { PluginInstallationService } from "#modules/plugins/installations/service";
import { DatabaseSession } from "#platform/db/session";

import { PluginUserBootstrapDispatcher } from "./plugin-dispatch";

export class UserBootstrap extends Context.Service<UserBootstrap>()(
	"@ryot-io/kernel-backend/modules/accounts/provisioning/bootstrap/UserBootstrap",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const random = yield* SecureRandom.SecureRandom;
			const accounts = yield* AuthRepository;
			const pluginBootstrap = yield* PluginUserBootstrapDispatcher;
			const pluginInstallations = yield* PluginInstallationService;
			const admission = yield* makeAccountAdmission;

			const perform = Effect.fn("UserBootstrap.perform")(function* (
				userId: string,
				accountUserId: UserId,
			) {
				if (userId !== accountUserId) {
					return yield* new DbError({
						message: "Bootstrap account identity does not match its user",
					});
				}
				yield* Effect.annotateCurrentSpan({ userId });
				const user = UserId.make(userId);
				const shouldSkip = yield* session.transaction(
					Effect.gen(function* () {
						const state = yield* accounts.lockBootstrapState(userId);
						yield* admission.admitAccount(accountUserId);
						return state?.bootstrapCompletedAt !== null;
					}),
				);
				if (shouldSkip) {
					return yield* Effect.void;
				}
				yield* pluginInstallations.provisionSystemInstallations(accountUserId);
				yield* pluginBootstrap.dispatchAll(user, accountUserId);
				yield* session.transaction(
					Effect.gen(function* () {
						const state = yield* accounts.lockBootstrapState(userId);
						yield* admission.admitAccount(accountUserId);
						if (state?.bootstrapCompletedAt !== null) {
							return;
						}
						const avatar =
							state.image === null || state.image === ""
								? avatarPath(yield* random.uuidV4())
								: null;
						yield* accounts.markBootstrapComplete(userId, avatar);
					}),
				);
				return yield* Effect.void;
			});

			return { perform, listIncomplete: accounts.listIncompleteBootstraps };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
