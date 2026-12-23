import { Layer } from "effect";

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
	ClientPageFreshness.layer,
	PluginEntitySaves.layer,
	PluginEnrichment.layer,
	PluginOperationsService.layer,
	PluginQueriesService.layer,
	DeviceStorage.layer.pipe(Layer.provide(ClientStorage.layer)),
);
