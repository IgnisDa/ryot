import { Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";

import { AdminApi } from "#/api/admin";
import { AuthenticatedApi } from "#/api/authenticated";
import { LiveUpdatesApi } from "#/api/live-updates";
import { PublicApi } from "#/api/public";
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
).pipe(Layer.provide(TransportLive));
