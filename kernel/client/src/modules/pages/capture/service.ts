import {
	PluginConflictError,
	PluginNotFoundError,
} from "@ryot-io/contract/modules/plugins/schemas";
import {
	PLUGIN_CAPTURE_MAX_BYTES,
	PLUGIN_CAPTURE_MAX_EDGE,
	type PluginCapture,
	type PluginCaptureLayout,
	type PluginDraftIdentity,
} from "@ryot-io/contract/modules/plugins/workspaces";
import type { PluginCaptureId } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { canvasBlob, createCanvas, decodeImage } from "@ryot-io/plugin-ui-sdk/canvas";
import { Effect, Schema } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PluginsApi } from "#/api/plugins";
import { KernelHostServices } from "#/host-services";

export type PreviewCapture = () => Effect.Effect<Blob, PreviewCaptureError>;

type SavedPreviewCapture = { readonly image: Blob; readonly capture: PluginCapture };

export class PreviewCaptureError extends Schema.TaggedError<
	PreviewCaptureError,
	{ readonly brand: unique symbol }
>()("PreviewCaptureError", { reason: Message }) {}

export const previewCaptureFailed = () =>
	new PreviewCaptureError({ reason: kernelMessage("error.plugins.capture-failed") });

const JPEG_QUALITIES = [0.85, 0.7, 0.55];

export const fitLongEdge = (width: number, height: number, maxEdge: number) => {
	const scale = Math.min(1, maxEdge / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
};

const encodeCapture = Effect.fn("encodePreviewCapture")(
	function* (source: Blob) {
		const image = yield* decodeImage(source);
		const { canvas, context } = yield* createCanvas;
		const size = fitLongEdge(image.naturalWidth, image.naturalHeight, PLUGIN_CAPTURE_MAX_EDGE);
		yield* Effect.try({
			catch: previewCaptureFailed,
			try: () => {
				canvas.width = size.width;
				canvas.height = size.height;
				context.drawImage(image, 0, 0, size.width, size.height);
			},
		});
		for (const quality of JPEG_QUALITIES) {
			const jpeg = yield* canvasBlob(canvas, "image/jpeg", quality);
			if (jpeg.size <= PLUGIN_CAPTURE_MAX_BYTES) {
				return jpeg;
			}
		}
		return yield* previewCaptureFailed();
	},
	Effect.scoped,
	Effect.mapError(previewCaptureFailed),
);

const saveFailure = (error: AuthenticatedApiError) =>
	new PreviewCaptureError({
		reason:
			Schema.is(PluginConflictError)(error.cause) &&
			error.cause.reason.code === "draft-revision-stale"
				? kernelMessage("client.plugins.error.draft-revision-stale")
				: kernelMessage("client.pages.capture.save-failed"),
	});

export const savePreviewCaptureMutation = createRyotHostMutation<
	{
		readonly capture: PreviewCapture;
		readonly layout: PluginCaptureLayout;
		readonly identity: PluginDraftIdentity;
	},
	SavedPreviewCapture,
	KernelHostServices,
	PreviewCaptureError
>(
	({ input, hostServices }) =>
		Effect.gen(function* () {
			const image = yield* input.capture().pipe(Effect.flatMap(encodeCapture));
			const bytes = yield* Effect.tryPromise({
				catch: previewCaptureFailed,
				try: () => image.arrayBuffer(),
			});
			const capture = yield* hostServices.runtime
				.runSync(PluginsApi)
				.saveCapture(hostServices.scope, {
					params: { layout: input.layout, pluginId: input.identity.pluginId },
					payload: {
						image: new Uint8Array(bytes),
						revisionId: input.identity.revisionId,
						draftRevision: input.identity.draftRevision,
					},
				})
				.pipe(Effect.mapError(saveFailure));
			return { image, capture };
		}),
	{ hostServices: KernelHostServices },
);

export const previewCaptureImageQuery = createRyotHostQuery<
	{ readonly captureId: PluginCaptureId },
	null | Blob,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(PluginsApi)
			.capture(hostServices.scope, { params: { captureId: input.captureId } })
			.pipe(
				Effect.map(
					(bytes): null | Blob => new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }),
				),
				Effect.catchIf(
					(error) =>
						Schema.is(PluginNotFoundError)(error.cause) &&
						error.cause.reason.code === "capture-not-found",
					() => Effect.succeed(null),
				),
			),
	{ hostServices: KernelHostServices },
);
