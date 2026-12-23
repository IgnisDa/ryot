import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import {
	type DownloadResolutionResponse,
	type ManagedAssetLocator,
	UploadBadRequest,
	UploadInternalError,
} from "@ryot-io/contract/modules/assets/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type {
	PluginAssetBridgeErrorReason,
	PluginAssetOutcome,
	PluginManagedAssetResolution,
} from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer, Schema } from "effect";

import {
	AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import { resolveApiUrl, type ServerOrigin } from "#/api/origin";
import type { ApiScope } from "#/api/scope";

class ManagedAssetResolutionError extends Schema.TaggedError<
	ManagedAssetResolutionError,
	{ readonly brand: unique symbol }
>()("ManagedAssetResolutionError", { cause: Schema.Unknown }) {}

const isUploadFailure = Schema.is(Schema.Union([UploadBadRequest, UploadInternalError]));

const isAuthenticationFailure = Schema.is(Schema.Union([AuthRateLimited, AuthUnauthorized]));

const classifyManagedAssetCause = (
	cause: unknown,
	isAccessFailure: (cause: unknown) => boolean,
): PluginAssetBridgeErrorReason =>
	isUploadFailure(cause) || isAccessFailure(cause) ? "asset-failed" : "transport";

export const classifyManagedAssetFailure = (error: unknown): PluginAssetBridgeErrorReason =>
	error instanceof AuthenticatedApiError
		? classifyManagedAssetCause(error.cause, isAuthenticationFailure)
		: "transport";

export const mapManagedAssetResolutions = (
	serverUrl: ServerOrigin,
	response: DownloadResolutionResponse,
): PluginManagedAssetResolution[] =>
	response.map(({ asset, expiresAt, downloadUrl }) => ({
		asset,
		expiresAt,
		url: resolveApiUrl(serverUrl, downloadUrl),
	}));

export class ManagedAssetsService extends Context.Service<ManagedAssetsService>()(
	"@ryot-io/kernel-client/modules/assets/managed-assets/ManagedAssetsService",
	{
		make: Effect.gen(function* () {
			const runUploads = bindAuthenticatedGroup(yield* AuthenticatedApi, "uploads");
			const read = Effect.fn("ManagedAssetsService.read")(function* (
				scope: ApiScope,
				assets: readonly ManagedAssetLocator[],
			) {
				if (assets.length === 0) {
					return [];
				}
				return yield* runUploads(scope, (group) =>
					group.resolveDownloads({ payload: { assets: [...assets] } }),
				).pipe(
					Effect.mapBoth({
						onFailure: (error) => new ManagedAssetResolutionError({ cause: error.cause }),
						onSuccess: (response) => mapManagedAssetResolutions(scope.serverUrl, response),
					}),
				);
			});
			const outcome = (
				scope: ApiScope,
				assets: readonly ManagedAssetLocator[],
			): Effect.Effect<PluginAssetOutcome> =>
				read(scope, assets).pipe(
					Effect.match({
						onSuccess: (resolutions) => ({ resolutions, outcome: "success" }) as const,
						onFailure: (error) =>
							({
								outcome: "failure",
								reason: classifyManagedAssetCause(error.cause, isAuthenticationFailure),
							}) as const,
					}),
				);
			return { read, outcome };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
