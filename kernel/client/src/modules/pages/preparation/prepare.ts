import {
	ClientPagePreparationError,
	type ClientPageTarget,
	type PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import { Effect, Schema } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export type ClientPagePreparation =
	| { readonly kind: "unavailable"; readonly reason: ClientPagePreparationError["reason"] }
	| {
			readonly kind: "ready";
			readonly clientPage: { readonly savedView: null; readonly prepared: PreparedClientPage };
	  };

const isPreparationError = Schema.is(ClientPagePreparationError);

export const prepareClientPage = (scope: ApiScope, target: ClientPageTarget) =>
	Effect.flatMap(AuthenticatedApi, (api) =>
		bindAuthenticatedGroup(api, "pages")(scope, (group) => group.prepare({ payload: { target } })),
	).pipe(
		Effect.map((prepared): ClientPagePreparation => ({
			kind: "ready",
			clientPage: { prepared, savedView: null },
		})),
		Effect.catchTag("AuthenticatedApiError", (error) =>
			isPreparationError(error.cause)
				? Effect.succeed<ClientPagePreparation>({ kind: "unavailable", reason: error.cause.reason })
				: Effect.fail(error),
		),
	);
