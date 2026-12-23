import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { DbError } from "@ryot-io/contract/errors";
import { ProviderEntityInternalError } from "@ryot-io/contract/modules/entity-providers/schemas";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestContentRestricted } from "#platform/http/content-restriction";

import { ProviderRouteDependencies } from "./layer";
import { makeProviderEntitySearchService } from "./search-service";
import { makeEntityImportService } from "./service";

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
		Effect.gen(function* () {
			const search = yield* makeProviderEntitySearchService;
			const imports = yield* makeEntityImportService;
			return handlers
				.handle("search", ({ payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* mapProviderEntityDbError(
							search.search(user, payload, yield* requestContentRestricted),
						);
					}),
				)
				.handle("searchOptions", ({ payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return {
							schema: yield* search
								.resolveSearchOptionsSchema(user, payload.providerId)
								.pipe(mapProviderEntityDbError),
						};
					}),
				)
				.handle("import", ({ payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* mapProviderEntityDbError(imports.import(user, payload));
					}),
				)
				.handle("getImportResult", ({ params }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* mapProviderEntityDbError(imports.getImportResult(user, params.jobId));
					}),
				)
				.handle("cancelImport", ({ params }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* mapProviderEntityDbError(imports.cancelImport(user, params.jobId));
					}),
				);
		}),
).pipe(Layer.provide(ProviderRouteDependencies));
