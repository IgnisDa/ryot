import { Context, Effect, Layer } from "effect";

import { PluginInstallationRepository } from "./repository";

export class PluginHomeSavedViewReferences extends Context.Service<PluginHomeSavedViewReferences>()(
	"@ryot-app/kernel-backend/modules/plugins/installations/home-saved-view-references/PluginHomeSavedViewReferences",
	{
		make: Effect.gen(function* () {
			const installations = yield* PluginInstallationRepository;
			return { clear: installations.clearHomeSavedViewReferences };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginInstallationRepository.layer),
	);
}
