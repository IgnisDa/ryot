import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import {
	ManagedAssetLocator,
	TemporaryUploadToken,
	UploadBadRequest,
	UploadInternalError,
} from "@ryot-io/contract/modules/assets/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import {
	PluginUploadBridgeErrorReason,
	type PluginUploadOutcome,
	type PluginUploadRequest,
	type PluginUploadResult,
} from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";

import {
	AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
	isReadOnlyFrameError,
} from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import { putBytes, type UploadByteTransfer } from "#/api/uploads";

class UploadsError extends Schema.TaggedError<UploadsError, { readonly brand: unique symbol }>()(
	"UploadsError",
	{ reason: PluginUploadBridgeErrorReason },
) {}

const isDeclaredUploadFailure = Schema.is(
	Schema.Union([AuthRateLimited, AuthUnauthorized, UploadBadRequest, UploadInternalError]),
);

const isManagedAssetLocator = Schema.is(ManagedAssetLocator);
const isTemporaryUploadToken = Schema.is(TemporaryUploadToken);

export const classifyUploadFailure = (error: unknown): PluginUploadBridgeErrorReason => {
	if (error instanceof UploadsError) {
		return error.reason;
	}
	if (isReadOnlyFrameError(error)) {
		return "read-only-frame";
	}
	return error instanceof AuthenticatedApiError && isDeclaredUploadFailure(error.cause)
		? "operation-failed"
		: "transport";
};

const failWith = (reason: PluginUploadBridgeErrorReason) => new UploadsError({ reason });

type TemporaryUploadRequest = Extract<PluginUploadRequest, { readonly action: "temporary" }>;
type PermanentUploadRequest = Extract<PluginUploadRequest, { readonly action: "permanent" }>;

export const makeUploads = (
	api: AuthenticatedApi["Service"],
	transfer: (scope: ApiScope, input: UploadByteTransfer) => ReturnType<typeof putBytes>,
) => {
	const runUploads = bindAuthenticatedGroup(api, "uploads");
	const transferFile = Effect.fn("Uploads.transferFile")(function* (
		scope: ApiScope,
		request: TemporaryUploadRequest | PermanentUploadRequest,
	) {
		const intent = yield* runUploads(scope, (group) =>
			group.createIntent({
				payload: {
					kind: request.action,
					size: request.source.size,
					fileName: request.fileName,
					contentType: request.contentType,
				},
			}),
		).pipe(Effect.mapError((error) => failWith(classifyUploadFailure(error))));
		return yield* transfer(scope, {
			source: request.source,
			uploadUrl: intent.uploadUrl,
			headers: { ...intent.headers },
			contentType: request.contentType,
		}).pipe(
			Effect.mapError((error) =>
				failWith(
					error instanceof AuthenticatedApiError && typeof error.cause === "number"
						? "operation-failed"
						: "transport",
				),
			),
		);
	});

	const uploadTemporary = Effect.fn("Uploads.uploadTemporary")(function* (
		scope: ApiScope,
		request: TemporaryUploadRequest,
	) {
		const completion = yield* transferFile(scope, request);
		return isTemporaryUploadToken(completion)
			? ({ token: completion, action: "temporary" } as const)
			: yield* failWith("malformed-result");
	});

	const uploadPermanent = Effect.fn("Uploads.uploadPermanent")(function* (
		scope: ApiScope,
		request: PermanentUploadRequest,
	) {
		const completion = yield* transferFile(scope, request);
		return isManagedAssetLocator(completion)
			? ({ asset: completion, action: "permanent" } as const)
			: yield* failWith("malformed-result");
	});

	const upload = (
		scope: ApiScope,
		request: PluginUploadRequest,
	): Effect.Effect<PluginUploadResult, UploadsError> => {
		if (request.action === "temporary") {
			return uploadTemporary(scope, request);
		}
		return uploadPermanent(scope, request);
	};

	const outcome = (
		scope: ApiScope,
		request: PluginUploadRequest,
	): Effect.Effect<PluginUploadOutcome> => {
		return upload(scope, request).pipe(
			Effect.match({
				onSuccess: (result) => ({ ...result, outcome: "success" }) as const,
				onFailure: (error) => ({ outcome: "failure", reason: error.reason }) as const,
			}),
		);
	};

	return { upload, outcome, uploadPermanent, uploadTemporary };
};

export class Uploads extends Context.Service<Uploads>()(
	"@ryot-io/kernel-client/modules/assets/uploads",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			const http = yield* HttpClient.HttpClient;
			return makeUploads(api, (scope, input) => putBytes(http, scope, input));
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
