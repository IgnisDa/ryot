import type { ContractRequest } from "@ryot-io/contract/client";
import { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { AuthenticatedApi } from "#/api/authenticated";
import { checkAccountDeletion } from "#/api/public";
import type { ApiScope } from "#/api/scope";

export class AccountApi extends Context.Service<AccountApi>()(
	"@ryot-io/kernel-client/api/account/AccountApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			const http = yield* HttpClient.HttpClient;
			return {
				deletionProof: (scope: ApiScope) =>
					api.run(scope, (client) => client.account.deletionProof()),
				refreshAvatar: (scope: ApiScope) =>
					api.run(scope, (client) => client.account.refreshAvatar()),
				selfDeletion: (scope: ApiScope, confirm: boolean) =>
					api.run(scope, (client) => client.account.selfDeletion({ payload: { confirm } })),
				rename: (scope: ApiScope, request: ContractRequest<"account", "rename">) =>
					api.run(scope, (client) => client.account.rename(request)),
				checkDeletion: (scope: ApiScope, proof: string) =>
					checkAccountDeletion(http, scope.serverUrl, { proof, userId: UserId.make(scope.userId) }),
				usage: (scope: ApiScope, payload: ContractRequest<"account", "usage">["payload"]) =>
					api.run(scope, (client) => client.account.usage({ payload })),
				createApiKey: (scope: ApiScope, request: ContractRequest<"account", "createApiKey">) =>
					api.run(scope, (client) => client.account.createApiKey(request)),
				revokeApiKey: (scope: ApiScope, request: ContractRequest<"account", "revokeApiKey">) =>
					api.run(scope, (client) => client.account.revokeApiKey(request)),
				updatePreferences: (
					scope: ApiScope,
					request: ContractRequest<"account", "updatePreferences">,
				) => api.run(scope, (client) => client.account.updatePreferences(request)),
				revokeConnectedApp: (
					scope: ApiScope,
					request: ContractRequest<"account", "revokeConnectedApp">,
				) => api.run(scope, (client) => client.account.revokeConnectedApp(request)),
				initializeInterfaceLocale: (
					scope: ApiScope,
					request: ContractRequest<"account", "initializeInterfaceLocale">,
				) => api.run(scope, (client) => client.account.initializeInterfaceLocale(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
