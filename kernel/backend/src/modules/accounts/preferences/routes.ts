import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { UserLifecycleService } from "../lifecycle/service";
import { UsageService } from "../usage/service";
import { UserSettingsService } from "./service";

export const AccountDeletionRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"accountDeletion",
	(handlers) =>
		handlers.handle("check", ({ payload }) =>
			Effect.flatMap(UserLifecycleService, (service) =>
				service.checkDeletion(payload.userId, payload.proof).pipe(dieOnDbError),
			),
		),
);

export const UserSettingsRoutesLive = HttpApiBuilder.group(RyotHttpApi, "account", (handlers) =>
	handlers
		.handle("usage", ({ payload }) =>
			Effect.gen(function* () {
				const service = yield* UsageService;
				return yield* service
					.command((yield* CurrentUser).id, yield* AuthorizationContext, payload)
					.pipe(dieOnDbError);
			}),
		)
		.handle("deletionProof", () =>
			Effect.gen(function* () {
				return yield* (yield* UserLifecycleService).deletionProof(
					(yield* CurrentUser).id,
					yield* AuthorizationContext,
				);
			}),
		)
		.handle("selfDeletion", ({ payload }) =>
			Effect.gen(function* () {
				const service = yield* UserLifecycleService;
				return yield* service
					.selfDeletion((yield* CurrentUser).id, yield* AuthorizationContext, payload.confirm)
					.pipe(dieOnDbError);
			}),
		)
		.handle("rename", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.rename(user, payload.name).pipe(dieOnDbError);
			}),
		)
		.handle("updatePreferences", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.updatePreferences(user, payload).pipe(dieOnDbError);
			}),
		)
		.handle("initializeInterfaceLocale", ({ payload }) =>
			Effect.gen(function* () {
				const authorization = yield* AuthorizationContext;
				if (authorization.impersonation !== undefined) {
					return;
				}
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				yield* service.initializeInterfaceLocale(user, payload.locale).pipe(dieOnDbError);
			}),
		)
		.handle("createApiKey", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.createApiKey(user, payload).pipe(dieOnDbError);
			}),
		)
		.handle("revokeApiKey", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.revokeApiKey(user, params.apiKeyId).pipe(dieOnDbError);
			}),
		)
		.handle("revokeConnectedApp", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.revokeConnectedApp(user, params.connectedAppId).pipe(dieOnDbError);
			}),
		)
		.handle("refreshAvatar", () =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* UserSettingsService;
				return yield* service.refreshAvatar(user).pipe(dieOnDbError);
			}),
		),
);
