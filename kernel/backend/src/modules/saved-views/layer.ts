import { Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { PluginCatalogInvalidatorLive } from "#modules/plugins/catalog/events";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginHomeSavedViewReferences } from "#modules/plugins/installations/home-saved-view-references";
import { PluginIngestionFence } from "#modules/plugins/packages/ingestion-fence";

import { SavedViewsRepository } from "./repository";
import { SavedViewPluginReferencesLive, SavedViewsService } from "./service";

export const SavedViewsServiceLive = SavedViewsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			SavedViewsRepository.layer,
			DefinitionCatalog.layer,
			PluginRuntimeResolverLive,
			PluginHomeSavedViewReferences.layer,
			PluginIngestionFence.layer,
			PluginCatalogInvalidatorLive,
		),
	),
	Layer.provide(DefinitionRepository.layer),
);

export const SavedViewPluginReferencesProvidedLive = SavedViewPluginReferencesLive.pipe(
	Layer.provide(SavedViewsServiceLive),
);
