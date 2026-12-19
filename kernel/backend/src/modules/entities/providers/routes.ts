import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { DbError } from "@ryot-io/contract/errors";
import { ProviderEntityInternalError } from "@ryot-io/contract/modules/entity-providers/schemas";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestContentRestricted } from "#platform/http/content-restriction";

import { ProviderEntitySearchService } from "./search-service";
import { EntityImportService } from "./service";

const mapProviderEntityDbError = <A, E, R>(effect: Effect.Effect<A, E | DbError, R>) =>
	effect.pipe(
		Effect.catchIf(
			(error): error is DbError => error instanceof DbError,
			(error) =>
				Effect.logError("provider entity request failed", error).pipe(
					Effect.andThen(new ProviderEntityInternalError({ reason: { code: "unexpected-error" } })),
				),
		),
	);

export const EntityProvidersRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"entityProviders",
	(handlers) =>
		handlers
			.handle("search", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ProviderEntitySearchService;
					return yield* mapProviderEntityDbError(
						service.search(user, payload, yield* requestContentRestricted),
					);
				}),
			)
			.handle("searchOptions", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ProviderEntitySearchService;
					return {
						schema: yield* service
							.resolveSearchOptionsSchema(user, payload.providerId)
							.pipe(mapProviderEntityDbError),
					};
				}),
			)
			.handle("import", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* EntityImportService;
					return yield* mapProviderEntityDbError(service.import(user, payload));
				}),
			)
			.handle("getImportResult", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* EntityImportService;
					return yield* mapProviderEntityDbError(service.getImportResult(user, params.jobId));
				}),
			)
			.handle("cancelImport", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* EntityImportService;
					return yield* mapProviderEntityDbError(service.cancelImport(user, params.jobId));
				}),
			),
);
