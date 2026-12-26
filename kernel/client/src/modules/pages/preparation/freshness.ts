import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class ClientPageFreshness extends Context.Service<ClientPageFreshness>()(
	"@ryot-io/kernel-client/modules/pages/preparation/freshness/ClientPageFreshness",
	{
		make: Effect.gen(function* () {
			const runPages = bindAuthenticatedGroup(yield* AuthenticatedApi, "pages");
			return {
				check: (scope: ApiScope, identity: PreparedClientPage["identity"]) =>
					runPages(scope, (group) => group.checkFreshness({ payload: { identity } })).pipe(
						Effect.map((result) => result.current),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
