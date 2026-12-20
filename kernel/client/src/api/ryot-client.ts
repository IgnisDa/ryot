import { stampExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import {
	createRyotClient,
	type RyotClientAdapter,
	RyotClientError,
} from "@ryot-io/plugin-client-sdk";
import { Effect } from "effect";

import { classifyCollectionFailure, CollectionsApi, mutateCollection } from "#/api/collections";
import { PublicApi } from "#/api/public";
import { classifyRyotQLFailure, RyotQLApi } from "#/api/ryotql";
import type { ApiScope } from "#/api/scope";
import { UploadsApi } from "#/api/uploads";
import {
	classifyManagedAssetFailure,
	mapManagedAssetResolutions,
} from "#/modules/assets/managed-assets";
import { classifyUploadFailure, Uploads } from "#/modules/assets/uploads";
import { loadEntitlements } from "#/modules/entitlements/service";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { loadAccount } from "#/modules/settings/account";
import type { ThemeStore } from "#/modules/theme/store";

type KernelApiRuntime = {
	readonly runSync: <A>(
		effect: Effect.Effect<
			A,
			never,
			Uploads | PublicApi | RyotQLApi | UploadsApi | CollectionsApi | EntityWatchService
		>,
	) => A;
};

export const createKernelRyotClient = (
	runtime: KernelApiRuntime,
	scope: ApiScope,
	theme: ThemeStore,
	openExternalLink?: RyotClientAdapter["openExternalLink"],
) => {
	return createRyotClient({
		theme,
		openExternalLink,
		watchEntities: (interest, onUpdate) =>
			runtime.runSync(
				Effect.map(EntityWatchService, (service) => service.watch(scope, interest, onUpdate)),
			),
		upload: (request) =>
			runtime
				.runSync(Uploads)
				.upload(scope, request)
				.pipe(
					Effect.mapError((error) => new RyotClientError({ reason: classifyUploadFailure(error) })),
				),
		mutateCollection: (request) =>
			mutateCollection(runtime.runSync(CollectionsApi), scope, request).pipe(
				Effect.mapError(
					(error) => new RyotClientError({ reason: classifyCollectionFailure(error) }),
				),
			),
		query: ({ source, ...request }) =>
			runtime
				.runSync(RyotQLApi)
				.execute(scope, {
					payload: { ...request, source: stampExecutionSource(KERNEL_NAMESPACE, source) },
				})
				.pipe(
					Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
				),
		describe: ({ source, ...request }) =>
			runtime
				.runSync(RyotQLApi)
				.describe(scope, {
					payload: { ...request, source: stampExecutionSource(KERNEL_NAMESPACE, source) },
				})
				.pipe(
					Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
				),
		readAccount: () =>
			loadAccount({
				scope,
				api: runtime.runSync(RyotQLApi),
				entitlements: loadEntitlements(scope.serverUrl).pipe(
					Effect.provideService(PublicApi, runtime.runSync(PublicApi)),
				),
			}).pipe(
				Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
			),
		resolveAssets: (assets) =>
			runtime
				.runSync(UploadsApi)
				.resolveDownloads(scope, { payload: { assets: [...assets] } })
				.pipe(
					Effect.mapBoth({
						onSuccess: (response) => mapManagedAssetResolutions(scope.serverUrl, response),
						onFailure: (error) =>
							new RyotClientError({ reason: classifyManagedAssetFailure(error) }),
					}),
				),
	});
};

export type KernelRyotClient = ReturnType<typeof createKernelRyotClient>;
