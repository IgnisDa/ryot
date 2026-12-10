import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import {
	DownloadResolutionInput,
	DownloadResolutionResponse,
	UploadBadRequest,
	UploadCompletion,
	UploadIntentInput,
	UploadIntentResponse,
	UploadInternalError,
} from "./schemas";

const uploadErrors = [
	UploadBadRequest.pipe(HttpApiSchema.status(400)),
	UploadInternalError.pipe(HttpApiSchema.status(500)),
] as const;

export const UploadsGroup = HttpApiGroup.make("uploads")
	.annotate(OpenApi.Description, "Creates upload intents and resolves download URLs")
	.add(
		HttpApiEndpoint.post("createIntent", "/uploads/intents", {
			error: uploadErrors,
			payload: UploadIntentInput,
			success: UploadIntentResponse,
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Creates a provider-neutral upload intent"),
	)
	.add(
		HttpApiEndpoint.post("resolveDownloads", "/uploads/downloads", {
			error: uploadErrors,
			payload: DownloadResolutionInput,
			success: DownloadResolutionResponse,
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Resolves download URLs for stored files"),
	)
	.middleware(AuthMiddleware);

export const UploadTransfersGroup = HttpApiGroup.make("uploadTransfers")
	.annotate(OpenApi.Description, "Accepts upload bytes and serves local files through signed URLs")
	.add(
		HttpApiEndpoint.put("put", "/uploads/intents/:intentId", {
			error: uploadErrors,
			success: UploadCompletion,
			query: { ticket: Schema.String },
			params: { intentId: Schema.String },
		}).annotate(OpenApi.Description, "Uploads the bytes of an upload intent and completes it"),
	)
	.add(
		HttpApiEndpoint.get("download", "/uploads/local/download", {
			error: uploadErrors,
			success: HttpApiSchema.StreamUint8Array(),
			query: {
				key: Schema.String,
				expires: Schema.String,
				signature: Schema.String,
				contentType: Schema.String,
			},
		}).annotate(OpenApi.Description, "Downloads a signed local file"),
	)
	.add(
		HttpApiEndpoint.head("downloadHead", "/uploads/local/download", {
			error: uploadErrors,
			success: Schema.Void,
			query: {
				key: Schema.String,
				expires: Schema.String,
				signature: Schema.String,
				contentType: Schema.String,
			},
		}).annotate(OpenApi.Description, "Reads metadata for a signed local file"),
	);
