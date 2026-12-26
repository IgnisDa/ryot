import { Effect, Schema } from "effect";

export class CanvasImageError extends Schema.TaggedError<
	CanvasImageError,
	{ readonly brand: unique symbol }
>()("CanvasImageError", { cause: Schema.Unknown }) {}

const imageError = (cause: unknown) => new CanvasImageError({ cause });

/** Frees a canvas's pixel memory, which browsers otherwise hold until the element is collected. */
export const releaseCanvas = (canvas: HTMLCanvasElement) =>
	Effect.sync(() => {
		canvas.width = 0;
		canvas.height = 0;
	});

export const createCanvas = Effect.acquireRelease(
	Effect.try({
		catch: imageError,
		try: () => {
			const canvas = document.createElement("canvas");
			const context = canvas.getContext("2d");
			if (!context) {
				throw new Error("Image rendering is unavailable");
			}
			return { canvas, context };
		},
	}),
	({ canvas }) => releaseCanvas(canvas),
);

export const decodeImage = Effect.fnUntraced(function* (blob: Blob) {
	const url = yield* Effect.acquireRelease(
		Effect.try({ catch: imageError, try: () => URL.createObjectURL(blob) }),
		(objectUrl) => Effect.sync(() => URL.revokeObjectURL(objectUrl)),
	);
	const image = new Image();
	image.src = url;
	yield* Effect.tryPromise({ catch: imageError, try: () => image.decode() });
	return image;
});

export const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
	Effect.callback<Blob, CanvasImageError>((resume) => {
		try {
			canvas.toBlob(
				(blob) =>
					resume(
						blob === null
							? Effect.fail(imageError(new Error("Image encoding failed")))
							: Effect.succeed(blob),
					),
				type,
				quality,
			);
		} catch (cause) {
			resume(Effect.fail(imageError(cause)));
		}
	});
