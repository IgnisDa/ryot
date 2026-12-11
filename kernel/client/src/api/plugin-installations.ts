import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class PluginInstallationsApi extends Context.Service<PluginInstallationsApi>()(
	"@ryot-io/kernel-client/api/plugin-installations/PluginInstallationsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				inspect: (scope: ApiScope, request: ContractRequest<"plugins", "inspect">) =>
					api.run(scope, (client) => client.plugins.inspect(request)),
				install: (scope: ApiScope, request: ContractRequest<"plugins", "install">) =>
					api.run(scope, (client) => client.plugins.install(request)),
				updatePackage: (scope: ApiScope, request: ContractRequest<"plugins", "update">) =>
					api.run(scope, (client) => client.plugins.update(request)),
				uninstall: (scope: ApiScope, request: ContractRequest<"plugins", "uninstall">) =>
					api.run(scope, (client) => client.plugins.uninstall(request)),
				setPublisher: (scope: ApiScope, request: ContractRequest<"plugins", "setPublisher">) =>
					api.run(scope, (client) => client.plugins.setPublisher(request)),
				update: (scope: ApiScope, request: ContractRequest<"plugins", "updatePluginState">) =>
					api.run(scope, (client) => client.plugins.updatePluginState(request)),
				discardWorkspace: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "discardWorkspace">,
				) => api.run(scope, (client) => client.plugins.discardWorkspace(request)),
				approveActivation: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "approveActivation">,
				) => api.run(scope, (client) => client.plugins.approveActivation(request)),
				declineActivation: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "declineActivation">,
				) => api.run(scope, (client) => client.plugins.declineActivation(request)),
				createExportTicket: (
					scope: ApiScope,
					request: ContractRequest<"plugins", "createExportTicket">,
				) => api.run(scope, (client) => client.plugins.createExportTicket(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
