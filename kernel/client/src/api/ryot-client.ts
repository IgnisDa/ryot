import { stampExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import {
	createRyotClient,
	type RyotClientAdapter,
	RyotClientError,
} from "@ryot-io/plugin-client-sdk";
import { Effect } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { classifyCollectionFailure, mutateCollection } from "#/api/collections";
import { PublicApi } from "#/api/public";
import { classifyRyotQLFailure } from "#/api/ryotql";
import type { ApiScope } from "#/api/scope";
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
		effect: Effect.Effect<A, never, Uploads | PublicApi | AuthenticatedApi | EntityWatchService>,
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
			mutateCollection(runtime.runSync(AuthenticatedApi), scope, request).pipe(
				Effect.mapError(
					(error) => new RyotClientError({ reason: classifyCollectionFailure(error) }),
				),
			),
		readAccount: () =>
			loadAccount({
				scope,
				api: runtime.runSync(AuthenticatedApi),
				entitlements: loadEntitlements(scope.serverUrl).pipe(
					Effect.provideService(PublicApi, runtime.runSync(PublicApi)),
				),
			}).pipe(
				Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
			),
		query: ({ source, ...request }) =>
			bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), "ryotql")(scope, (group) =>
				group.execute({
					payload: { ...request, source: stampExecutionSource(KERNEL_NAMESPACE, source) },
				}),
			).pipe(
				Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
			),
		describe: ({ source, ...request }) =>
			bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), "ryotql")(scope, (group) =>
				group.describe({
					payload: { ...request, source: stampExecutionSource(KERNEL_NAMESPACE, source) },
				}),
			).pipe(
				Effect.mapError((error) => new RyotClientError({ reason: classifyRyotQLFailure(error) })),
			),
		resolveAssets: (assets) =>
			bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), "uploads")(scope, (group) =>
				group.resolveDownloads({ payload: { assets: [...assets] } }),
			).pipe(
				Effect.mapBoth({
					onSuccess: (response) => mapManagedAssetResolutions(scope.serverUrl, response),
					onFailure: (error) => new RyotClientError({ reason: classifyManagedAssetFailure(error) }),
				}),
			),
	});
};

export type KernelRyotClient = ReturnType<typeof createKernelRyotClient>;
