import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class ApplicationsApi extends Context.Service<ApplicationsApi>()(
	"@ryot-io/kernel-client/api/applications/ApplicationsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				get: (scope: ApiScope) => api.run(scope, (client) => client.applications.get()),
				summary: (scope: ApiScope, request: ContractRequest<"applications", "summary">) =>
					api.run(scope, (client) => client.applications.summary(request)),
				arrangement: (scope: ApiScope) =>
					api.run(scope, (client) => client.applications.arrangement()),
				replaceSelection: (
					scope: ApiScope,
					request: ContractRequest<"applications", "replaceSelection">,
				) => api.run(scope, (client) => client.applications.replaceSelection(request)),
				undoHome: (scope: ApiScope, request: ContractRequest<"applications", "undoHome">) =>
					api.run(scope, (client) => client.applications.undoHome(request)),
				replaceHome: (scope: ApiScope, request: ContractRequest<"applications", "replaceHome">) =>
					api.run(scope, (client) => client.applications.replaceHome(request)),
				invokeAction: (scope: ApiScope, request: ContractRequest<"applications", "invokeAction">) =>
					api.run(scope, (client) => client.applications.invokeAction(request)),
				actionOptions: (
					scope: ApiScope,
					request: ContractRequest<"applications", "actionOptions">,
				) => api.run(scope, (client) => client.applications.actionOptions(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
