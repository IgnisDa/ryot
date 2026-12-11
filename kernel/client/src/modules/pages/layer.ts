import { Layer } from "effect";

import { EntitiesApi } from "#/api/entities";
import { PagesApi } from "#/api/pages";
import { PluginsApi } from "#/api/plugins";
import { RyotQLApi } from "#/api/ryotql";
import { PluginCalendarSources } from "#/modules/pages/bridge/calendar-sources";
import { DeviceStorage } from "#/modules/pages/bridge/device-storage";
import { PluginEnrichment } from "#/modules/pages/bridge/enrichment";
import { PluginEntitySaves } from "#/modules/pages/bridge/entity-saves";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";
import { PluginQueriesService } from "#/modules/pages/bridge/queries";
import { ClientPageFreshness } from "#/modules/pages/preparation/freshness";
import { ClientStorage } from "#/persistence/storage";

export const PagesLive = Layer.mergeAll(
	PluginCalendarSources.layer,
	ClientPageFreshness.layer.pipe(Layer.provide(PagesApi.layer)),
	PluginEntitySaves.layer.pipe(Layer.provide(EntitiesApi.layer)),
	PluginEnrichment.layer.pipe(Layer.provide(EntitiesApi.layer)),
	PluginOperationsService.layer.pipe(Layer.provide(PluginsApi.layer)),
	PluginQueriesService.layer.pipe(Layer.provide(RyotQLApi.layer)),
	DeviceStorage.layer.pipe(Layer.provide(ClientStorage.layer)),
);
