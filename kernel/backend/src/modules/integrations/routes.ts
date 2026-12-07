import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { IntegrationsService } from "./service";

export const IntegrationsRoutesLive = HttpApiBuilder.group(
	AppContract,
	"integrations",
	(handlers) =>
		handlers
			.handle("create", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					return yield* service.create(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("update", ({ params, payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					return yield* service.update(user.id, params.integrationId, payload).pipe(dieOnDbError);
				}),
			)
			.handle("delete", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					return yield* service.delete(user, params.integrationId).pipe(dieOnDbError);
				}),
			)
			.handle("sync", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					return yield* service.syncAll(user.id).pipe(dieOnDbError);
				}),
			)
			.handle("webhook", ({ params, payload, request, headers }) =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					return yield* service
						.handleWebhook({
							rawBody: payload,
							webhookToken: params.webhookToken,
							submissionKey: headers["idempotency-key"],
							contentType: request.headers["content-type"] ?? "application/json",
						})
						.pipe(dieOnDbError);
				}),
			),
);
