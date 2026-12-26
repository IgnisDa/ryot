import { Layer } from "effect";

import { ApiLive, TransportLive } from "#/api/layer";
import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { Uploads } from "#/modules/assets/uploads";
import { AuthLive } from "#/modules/auth/layer";
import { BackgroundSubmissionService } from "#/modules/background-submissions/service";
import { DevicePlatformLive } from "#/modules/device/platform";
import { DeviceService } from "#/modules/device/service";
import { FileDownloads } from "#/modules/downloads/file";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { EntityWatchTransport } from "#/modules/entity-watches/transport";
import { ExternalLinksLive } from "#/modules/external-links/layer";
import { ImportsService } from "#/modules/imports/service";
import { InstanceAdminLive } from "#/modules/instance-admin/layer";
import { IntegrationsLive } from "#/modules/integrations/layer";
import { IosLiveActivityPlatformLive } from "#/modules/ios-live-activities/platform";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";
import { DeepLinkClaims } from "#/modules/navigation/deep-link";
import { NotificationChannelsService } from "#/modules/notifications/service";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";
import { ClientPageFreshness } from "#/modules/pages/preparation/freshness";
import { PluginCatalogEventsService } from "#/modules/plugins/catalog/events";
import { PluginCatalogService } from "#/modules/plugins/catalog/service";
import { PluginManagementService } from "#/modules/plugins/management/service";
import { ProviderAddService } from "#/modules/provider-add/service";
import { LocalNetworkLive } from "#/modules/server/local-network";
import { SetupChanges } from "#/modules/setup-changes/service";
import { PhotoImages } from "#/modules/trackers/photo-service";

export const ClientLive = Layer.mergeAll(
	IosLiveActivitiesService.layer.pipe(Layer.provide(IosLiveActivityPlatformLive)),
	DeviceService.layer.pipe(Layer.provide(DevicePlatformLive)),
	ManagedAssetsService.layer,
	Uploads.layer,
	EntityWatchService.layer.pipe(Layer.provide(EntityWatchTransport.layer)),
	ExternalLinksLive,
	InstanceAdminLive,
	ImportsService.layer,
	LocalNetworkLive,
	IntegrationsLive.pipe(Layer.provideMerge(DeepLinkClaims.layer)),
	NotificationChannelsService.layer,
	ClientPageFreshness.layer,
	PluginManagementService.layer,
	PluginCatalogService.layer,
	PluginCatalogEventsService.layer,
	BackgroundSubmissionService.layer.pipe(Layer.provideMerge(PluginOperationsService.layer)),
	SetupChanges.layer,
	ProviderAddService.layer,
	PhotoImages.layer,
).pipe(
	Layer.provideMerge(FileDownloads.layer),
	Layer.provideMerge(AuthLive),
	Layer.provideMerge(ApiLive),
	Layer.provide(TransportLive),
);
