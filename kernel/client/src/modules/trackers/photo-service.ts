import { PhotoUpload } from "@ryot-io/contract/modules/applications/trackers";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	canvasBlob,
	CanvasImageError,
	createCanvas,
	decodeImage,
} from "@ryot-io/plugin-ui-sdk/canvas";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Context, Effect, Layer, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { ApplicationsApi } from "#/api/applications";
import { KernelHostServices } from "#/host-services";
import { FileDownloads } from "#/modules/downloads/file";
import { fitLongEdge } from "#/modules/pages/capture/service";

export type PhotoSize = "original" | "thumbnail";
export type PhotoMime = (typeof PhotoUpload.Type)["mime"];

export const PHOTO_LIMIT = 8;
export const PHOTO_MIMES: readonly PhotoMime[] = PhotoUpload.fields.mime.literals;

const ORIGINAL_MAX_BYTES = 5 * 1024 * 1024;
const THUMBNAIL_MAX_BYTES = 256 * 1024;
const THUMBNAIL_MAX_EDGE = 640;
const THUMBNAIL_QUALITIES = [0.82, 0.7, 0.55, 0.4];
const COPY_QUALITY = 0.92;
// iOS WebKit refuses canvases above this many pixels.
const CANVAS_MAX_AREA = 16_777_216;
const COPY_EXTENSIONS: Readonly<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

export class PhotoError extends Schema.TaggedError<PhotoError, { readonly brand: unique symbol }>()(
	"PhotoError",
	{ reason: Message },
) {}

export const photoMime = (file: Blob) => PHOTO_MIMES.find((mime) => mime === file.type);

export const photoRejection = (file: Blob): Message | undefined => {
	if (photoMime(file) === undefined) {
		return kernelMessage("client.records.photos.unsupported");
	}
	return file.size > ORIGINAL_MAX_BYTES
		? kernelMessage("client.records.photos.too-large")
		: undefined;
};

const fitArea = (width: number, height: number) => {
	const scale = Math.min(1, Math.sqrt(CANVAS_MAX_AREA / (width * height)));
	return {
		width: Math.max(1, Math.floor(width * scale)),
		height: Math.max(1, Math.floor(height * scale)),
	};
};

const redraw = Effect.fnUntraced(function* (
	source: Blob,
	fit: (width: number, height: number) => { readonly width: number; readonly height: number },
	encode: (canvas: HTMLCanvasElement) => Effect.Effect<Blob, CanvasImageError>,
) {
	const image = yield* decodeImage(source);
	const { canvas, context } = yield* createCanvas;
	const size = fit(image.naturalWidth, image.naturalHeight);
	yield* Effect.try({
		catch: (cause) => new CanvasImageError({ cause }),
		try: () => {
			canvas.width = size.width;
			canvas.height = size.height;
			context.fillStyle = "#fff";
			context.fillRect(0, 0, size.width, size.height);
			context.drawImage(image, 0, 0, size.width, size.height);
		},
	});
	return yield* encode(canvas);
}, Effect.scoped);

export class PhotoImages extends Context.Service<
	PhotoImages,
	{
		readonly copy: (source: Blob) => Effect.Effect<Blob, CanvasImageError>;
		readonly thumbnail: (source: Blob) => Effect.Effect<Blob, CanvasImageError>;
	}
>()("@ryot-io/kernel-client/modules/trackers/photo-service/PhotoImages", {
	make: Effect.succeed({
		copy: (source: Blob) =>
			redraw(source, fitArea, (canvas) => canvasBlob(canvas, source.type, COPY_QUALITY)),
		thumbnail: (source: Blob) =>
			redraw(
				source,
				(width, height) => fitLongEdge(width, height, THUMBNAIL_MAX_EDGE),
				Effect.fnUntraced(function* (canvas) {
					for (const quality of THUMBNAIL_QUALITIES) {
						const jpeg = yield* canvasBlob(canvas, "image/jpeg", quality);
						if (jpeg.size <= THUMBNAIL_MAX_BYTES) {
							return jpeg;
						}
					}
					return yield* new CanvasImageError({ cause: new Error("Thumbnail is too large") });
				}),
			),
	}),
}) {
	static readonly layer = Layer.effect(this, this.make);
}

const uploadFailed = () =>
	new PhotoError({ reason: kernelMessage("client.records.photos.upload-failed", { count: 1 }) });

const base64 = (blob: Blob) =>
	Effect.tryPromise({ catch: uploadFailed, try: () => blob.arrayBuffer() }).pipe(
		Effect.map((buffer) => Base64.encode(new Uint8Array(buffer))),
	);

export const uploadPhotoMutation = createRyotHostMutation<
	{ readonly file: Blob; readonly mime: PhotoMime },
	string,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) =>
		Effect.gen(function* () {
			const thumbnail = yield* hostServices.runtime.runSync(PhotoImages).thumbnail(input.file);
			const [original, preview] = yield* Effect.all([base64(input.file), base64(thumbnail)]);
			const uploaded = yield* hostServices.runtime
				.runSync(ApplicationsApi)
				.uploadPhoto(hostServices.scope, {
					payload: { original, id: createUuid(), mime: input.mime, thumbnail: preview },
				});
			return uploaded.id;
		}).pipe(Effect.mapError(uploadFailed)),
	{ hostServices: KernelHostServices },
);

export const photoQuery = createRyotHostQuery<
	{ readonly id: string; readonly size: PhotoSize },
	Blob,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.photo(hostServices.scope, { query: { id: input.id, size: input.size } })
			.pipe(
				Effect.flatMap(({ data, mime }) =>
					Effect.fromResult(Base64.decode(data)).pipe(
						Effect.map((bytes) => new Blob([new Uint8Array(bytes)], { type: mime })),
					),
				),
				Effect.mapError(
					() => new PhotoError({ reason: kernelMessage("client.records.photos.load-failed") }),
				),
			),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const savePhotoCopyMutation = createRyotHostMutation<
	{ readonly name: string; readonly original: Blob },
	void,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) =>
		Effect.gen(function* () {
			const copy = yield* hostServices.runtime.runSync(PhotoImages).copy(input.original);
			const extension = COPY_EXTENSIONS[copy.type] ?? "png";
			yield* hostServices.runtime
				.runSync(FileDownloads)
				.download({ source: copy, fileName: `${input.name}.${extension}` });
		}).pipe(
			Effect.mapError(
				() => new PhotoError({ reason: kernelMessage("client.records.photos.save-failed") }),
			),
		),
	{ hostServices: KernelHostServices },
);
