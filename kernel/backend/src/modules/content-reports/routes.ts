import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { DbError, dieOnDbError } from "@ryot-io/contract/errors";
import { InstanceAdminInternalFailure } from "@ryot-io/instance-contract/account-admin";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { makeContentReportsService } from "./service";

export const ContentReportsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"contentReports",
	(handlers) =>
		Effect.map(makeContentReportsService, (reports) =>
			handlers
				.handle("flagEntity", ({ payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						yield* reports.flagEntity(user.id, payload).pipe(dieOnDbError);
					}),
				)
				.handle("reportPlugin", ({ payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						yield* reports.reportPlugin(user.id, payload).pipe(dieOnDbError);
					}),
				)
				.handle("showEntity", ({ params }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						yield* reports.showEntity(user.id, params.entityId).pipe(dieOnDbError);
					}),
				),
		),
);

export const ContentReportsAdminRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"contentReportsAdmin",
	(handlers) =>
		Effect.map(makeContentReportsService, (reports) =>
			handlers.handle("review", ({ params, payload }) =>
				reports.review(params.reportId, payload).pipe(
					Effect.catchIf(
						(error) => error instanceof DbError,
						() =>
							Effect.fail(
								new InstanceAdminInternalFailure({ reason: { code: "persistence-failed" } }),
							),
					),
				),
			),
		),
);
