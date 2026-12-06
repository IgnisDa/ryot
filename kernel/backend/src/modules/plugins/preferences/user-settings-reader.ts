import { Context, Effect, Layer } from "effect";

import { PluginInstallationRepository } from "../installations/repository";

export class PluginUserSettingsReader extends Context.Service<PluginUserSettingsReader>()(
	"@ryot-app/kernel-backend/modules/plugins/preferences/user-settings-reader/PluginUserSettingsReader",
	{
		make: Effect.gen(function* () {
			const installations = yield* PluginInstallationRepository;
			return { forRevision: installations.findUserSettingsForRevision };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginInstallationRepository.layer),
	);
}
