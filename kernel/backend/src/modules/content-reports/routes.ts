import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { DbError, dieOnDbError } from "@ryot-io/contract/errors";
import { InstanceAdminInternalFailure } from "@ryot-io/instance-contract/account-admin";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ContentReportsService } from "./service";

export const ContentReportsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"contentReports",
	(handlers) =>
		handlers
			.handle("flagEntity", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ContentReportsService;
					yield* service.flagEntity(user.id, payload).pipe(dieOnDbError);
				}),
			)
			.handle("reportPlugin", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ContentReportsService;
					yield* service.reportPlugin(user.id, payload).pipe(dieOnDbError);
				}),
			)
			.handle("showEntity", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ContentReportsService;
					yield* service.showEntity(user.id, params.entityId).pipe(dieOnDbError);
				}),
			),
);

export const ContentReportsAdminRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"contentReportsAdmin",
	(handlers) =>
		handlers.handle("review", ({ params, payload }) =>
			Effect.gen(function* () {
				const service = yield* ContentReportsService;
				yield* service.review(params.reportId, payload).pipe(
					Effect.catchIf(
						(error) => error instanceof DbError,
						() =>
							Effect.fail(
								new InstanceAdminInternalFailure({ reason: { code: "persistence-failed" } }),
							),
					),
				);
			}),
		),
);
