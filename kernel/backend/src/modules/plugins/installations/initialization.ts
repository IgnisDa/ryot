import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { PluginInstallationRepository } from "./repository";

export class PluginInstallationInitialization extends Context.Service<PluginInstallationInitialization>()(
	"@ryot-app/kernel-backend/modules/plugins/installations/initialization/PluginInstallationInitialization",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const installations = yield* PluginInstallationRepository;
			return {
				completeSystem: Effect.fn("PluginInstallationInitialization.completeSystem")(
					(input: Parameters<typeof installations.completeSystemInitialization>[0]) =>
						database.transaction(installations.completeSystemInitialization(input)),
				),
				completeNoEntries: Effect.fn("PluginInstallationInitialization.completeNoEntries")(
					(input: Parameters<typeof installations.completeNoEntryInitializations>[0]) =>
						database.transaction(installations.completeNoEntryInitializations(input)),
				),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginInstallationRepository.layer),
	);
}
