import { PLUGIN_CAPTURE_MAX_EDGE } from "@ryot-io/contract/modules/plugins/workspaces";
import { canvasBlob, CanvasImageError, releaseCanvas } from "@ryot-io/plugin-ui-sdk/canvas";
import { Effect } from "effect";

export type RenderCapture = Effect.Effect<Blob, CanvasImageError>;

// The document's policy blocks fetching other sites' images and signed file URLs, so they draw as
// this neutral gray pixel.
const UNAVAILABLE_IMAGE =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOYAwAAngCdlBo8mgAAAABJRU5ErkJggg==";

const renderError = (cause: unknown) => new CanvasImageError({ cause });

export const renderVisibleViewport: RenderCapture = Effect.gen(function* () {
	const { toCanvas } = yield* Effect.tryPromise({
		catch: renderError,
		try: () => import("html-to-image"),
	});
	const width = window.innerWidth;
	const height = window.innerHeight;
	const canvas = yield* Effect.acquireRelease(
		Effect.tryPromise({
			catch: renderError,
			try: () =>
				toCanvas(document.body, {
					width,
					height,
					imagePlaceholder: UNAVAILABLE_IMAGE,
					backgroundColor: getComputedStyle(document.body).backgroundColor,
					pixelRatio: Math.min(
						window.devicePixelRatio,
						PLUGIN_CAPTURE_MAX_EDGE / Math.max(width, height),
					),
				}),
		}),
		releaseCanvas,
	);
	return yield* canvasBlob(canvas, "image/png");
}).pipe(Effect.scoped);
