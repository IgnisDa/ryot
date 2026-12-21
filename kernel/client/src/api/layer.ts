import { Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";

import { AccountApi } from "#/api/account";
import { AdminApi } from "#/api/admin";
import { AuthenticatedApi } from "#/api/authenticated";
import { BackupsApi } from "#/api/backups";
import { CollectionsApi } from "#/api/collections";
import { ImportsApi } from "#/api/imports";
import { InstanceAdminApi } from "#/api/instance-admin";
import { LiveUpdatesApi } from "#/api/live-updates";
import { PluginsApi } from "#/api/plugins";
import { PublicApi } from "#/api/public";
import { RyotQLApi } from "#/api/ryotql";
import { UploadsApi } from "#/api/uploads";
import { RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { DownloadsLive } from "#/modules/downloads/layer";

export const TransportLive = Layer.mergeAll(
	AdminApi.layer.pipe(Layer.provide(DownloadsLive)),
	AuthenticatedApi.layer,
	DownloadsLive,
).pipe(
	Layer.provideMerge(OAuthTokenService.layer),
	Layer.provideMerge(RuntimeOAuthClientService.layer),
	Layer.provideMerge(FetchHttpClient.layer),
	Layer.provide(SecureRandom.layerWebCrypto),
);

export const ApiLive = Layer.mergeAll(
	Layer.effect(AuthenticatedApi, AuthenticatedApi),
	Layer.effect(HttpClient.HttpClient, HttpClient.HttpClient),
	PublicApi.layer,
	LiveUpdatesApi.layer,
	RyotQLApi.layer,
	BackupsApi.layer,
	CollectionsApi.layer,
	UploadsApi.layer,
	PluginsApi.layer,
	ImportsApi.layer,
	InstanceAdminApi.layer,
	AccountApi.layer,
).pipe(Layer.provide(TransportLive));
