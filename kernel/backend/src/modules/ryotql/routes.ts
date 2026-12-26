import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestContentRestricted } from "#platform/http/content-restriction";

import { makeRememberedDocuments } from "./remembered-documents";
import { RyotQLService } from "./service";

export const RyotQLRoutesLive = HttpApiBuilder.group(RyotHttpApi, "ryotql", (handlers) => {
	const documents = makeRememberedDocuments();
	return handlers
		.handle("describe", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				return yield* (yield* RyotQLService).describe(
					user,
					payload.source,
					"kernel",
					authorization,
					payload.arguments,
				);
			}),
		)
		.handle("describePlugin", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				return yield* (yield* RyotQLService).describe(
					user,
					payload.source,
					"plugin",
					authorization,
					payload.arguments,
				);
			}),
		)
		.handle("execute", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* RyotQLService;
				return yield* service.execute(
					user,
					payload,
					authorization,
					yield* requestContentRestricted,
				);
			}),
		)
		.handle("executePlugin", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* RyotQLService;
				return yield* service.executeForPluginAudience(
					user,
					yield* documents.resolve(user.id, payload),
					authorization,
					yield* requestContentRestricted,
				);
			}),
		);
});

export const AdminRyotQLRoutesLive = HttpApiBuilder.group(RyotHttpApi, "adminRyotql", (handlers) =>
	handlers
		.handle("describe", ({ payload }) =>
			Effect.flatMap(RyotQLService, (service) =>
				service.describeForAdmin(payload.source, payload.arguments),
			),
		)
		.handle("execute", ({ payload }) =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				return yield* service.executeForAdmin(payload, yield* requestContentRestricted);
			}),
		),
);
