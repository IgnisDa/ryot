import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class ReleaseNotesApi extends Context.Service<ReleaseNotesApi>()(
	"@ryot-io/kernel-client/api/release-notes/ReleaseNotesApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				list: (scope: ApiScope) => api.run(scope, (client) => client.releaseNotes.list()),
				unseen: (scope: ApiScope) => api.run(scope, (client) => client.releaseNotes.unseen()),
				markSeen: (scope: ApiScope, request: ContractRequest<"releaseNotes", "markSeen">) =>
					api.run(scope, (client) => client.releaseNotes.markSeen(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
