import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AuthService } from "#modules/accounts/auth/service";
import { FoldMarks } from "#modules/derived-values/marks";

import { UserLifecycleService } from "../lifecycle/service";
import { UsageService } from "../usage/service";
import { makeUserSettingsService } from "./service";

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
	Effect.map(makeUserSettingsService, (settings) =>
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
					return yield* settings.rename(user, payload.name).pipe(dieOnDbError);
				}),
			)
			.handle("changePassword", ({ payload }) =>
				Effect.gen(function* () {
					const auth = yield* AuthService;
					const state = yield* auth
						.changePassword((yield* CurrentUser).id, yield* AuthorizationContext, payload)
						.pipe(dieOnDbError);
					return { state };
				}),
			)
			.handle("updatePreferences", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.updatePreferences(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("initializeInterfaceLocale", ({ payload }) =>
				Effect.gen(function* () {
					const authorization = yield* AuthorizationContext;
					if (authorization.impersonation !== undefined) {
						return;
					}
					const user = yield* CurrentUser;
					yield* settings.initializeInterfaceLocale(user, payload.locale).pipe(dieOnDbError);
				}),
			)
			.handle("createApiKey", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.createApiKey(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("revokeApiKey", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.revokeApiKey(user, params.apiKeyId).pipe(dieOnDbError);
				}),
			)
			.handle("revokeConnectedApp", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.revokeConnectedApp(user, params.connectedAppId).pipe(dieOnDbError);
				}),
			)
			.handle("dismissGettingStarted", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.dismissGettingStarted(user).pipe(dieOnDbError);
				}),
			)
			.handle("refreshAvatar", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* settings.refreshAvatar(user).pipe(dieOnDbError);
				}),
			),
	),
).pipe(Layer.provide(FoldMarks.layer));
