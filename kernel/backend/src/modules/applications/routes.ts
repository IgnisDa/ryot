import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { ApplicationsService } from "./service";

export const ApplicationsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"applications",
	(handlers) =>
		handlers
			.handle("get", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService).get(user).pipe(dieOnDbError);
				}),
			)
			.handle("replaceSelection", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("pagePreference", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.pagePreference(user, query.href)
						.pipe(dieOnDbError);
				}),
			)
			.handle("updatePagePreference", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.updatePagePreference(user, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("arrangement", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService).arrangement(user).pipe(dieOnDbError);
				}),
			)
			.handle("summary", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.summary(user, query.key, yield* AuthorizationContext)
						.pipe(dieOnDbError);
				}),
			)
			.handle("replaceHome", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("undoHome", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("actionOptions", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const authorization = yield* AuthorizationContext;
					return yield* (yield* ApplicationsService)
						.actionOptions(user, query, authorization)
						.pipe(dieOnDbError);
				}),
			)
			.handle("invokeAction", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const request = yield* HttpServerRequest.HttpServerRequest;
					return yield* (yield* ApplicationsService)
						.invokeAction(user, payload, {
							headers: request.headers,
							credentialTarget: { method: request.method },
						})
						.pipe(dieOnDbError);
				}),
			),
);
