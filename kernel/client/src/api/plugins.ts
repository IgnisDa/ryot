import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class PluginsApi extends Context.Service<PluginsApi>()(
	"@ryot-io/kernel-client/api/plugins/PluginsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				messages: (scope: ApiScope, locale: string) =>
					api.run(scope, (client) => client.plugins.messages({ params: { locale } })),
				invoke: (scope: ApiScope, request: ContractRequest<"plugins", "invoke">) =>
					api.run(scope, (client) => client.plugins.invoke(request)),
				capture: (scope: ApiScope, request: ContractRequest<"plugins", "capture">) =>
					api.run(scope, (client) => client.plugins.capture(request)),
				saveCapture: (scope: ApiScope, request: ContractRequest<"plugins", "saveCapture">) =>
					api.run(scope, (client) => client.plugins.saveCapture(request)),
				revisionClient: (scope: ApiScope, request: ContractRequest<"plugins", "revisionClient">) =>
					api.run(scope, (client) => client.plugins.revisionClient(request)),
				saveUserSettings: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "saveUserSettings">,
				) => api.run(scope, (client) => client.plugins.saveUserSettings(request)),
				resetUserSettings: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "resetUserSettings">,
				) => api.run(scope, (client) => client.plugins.resetUserSettings(request)),
				captureOperation: (
					scope: ApiScope,
					request: ContractRequest<"applications", "captureOperation">,
				) => api.run(scope, (client) => client.applications.captureOperation(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
