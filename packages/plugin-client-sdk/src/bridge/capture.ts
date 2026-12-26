import { PLUGIN_CAPTURE_MAX_EDGE } from "@ryot-io/contract/modules/plugins/drafts";
import { canvasBlob, CanvasImageError, releaseCanvas } from "@ryot-io/plugin-ui-sdk/canvas";
import { Effect } from "effect";
import type { toCanvas } from "html-to-image";

export type RenderCapture = Effect.Effect<Blob, CanvasImageError>;

// The document's policy blocks fetching other sites' images and signed file URLs, so they draw as
// this neutral gray pixel.
const UNAVAILABLE_IMAGE =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOYAwAAngCdlBo8mgAAAABJRU5ErkJggg==";

// The largest canvas an iPhone can draw.
const MAX_CANVAS_PIXELS = 4096 * 4096;

// The space above the title once the screen's bar is left out.
const BARLESS_TOP_SPACE = 24;

const renderError = (cause: unknown) => new CanvasImageError({ cause });

type CaptureOptions = NonNullable<Parameters<typeof toCanvas>[1]>;

const hiddenScrollbars = Effect.acquireRelease(
	Effect.sync(() => {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("* { scrollbar-width: none !important; }");
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		return sheet;
	}),
	(sheet) =>
		Effect.sync(() => {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
		}),
);

/** Charts are copied with their `var(--color)` fills, which older browsers cannot resolve in the picture. */
const chartVariables = (element: HTMLElement) => {
	const style = getComputedStyle(element);
	const names = new Set(
		Array.from(element.querySelectorAll("svg")).flatMap((chart) =>
			Array.from(chart.outerHTML.matchAll(/var\((--[\w-]+)/g), ([, name = ""]) => name),
		),
	);
	const declarations = Array.from(names, (name) => `${name}: ${style.getPropertyValue(name)};`);
	return `:root { ${declarations.join(" ")} }`;
};

const renderElement = Effect.fnUntraced(function* (element: HTMLElement, options: CaptureOptions) {
	const htmlToImage = yield* Effect.tryPromise({
		catch: renderError,
		try: () => import("html-to-image"),
	});
	const fonts = yield* Effect.tryPromise({
		catch: renderError,
		try: () => htmlToImage.getFontEmbedCSS(element, { imagePlaceholder: UNAVAILABLE_IMAGE }),
	});
	yield* hiddenScrollbars;
	const canvas = yield* Effect.acquireRelease(
		Effect.tryPromise({
			catch: renderError,
			try: () =>
				htmlToImage.toCanvas(element, {
					imagePlaceholder: UNAVAILABLE_IMAGE,
					fontEmbedCSS: `${fonts}\n${chartVariables(element)}`,
					backgroundColor: getComputedStyle(document.body).backgroundColor,
					...options,
				}),
		}),
		releaseCanvas,
	);
	return yield* canvasBlob(canvas, "image/png");
}, Effect.scoped);

export const renderVisibleViewport: RenderCapture = Effect.suspend(() => {
	const width = window.innerWidth;
	const height = window.innerHeight;
	return renderElement(document.body, {
		width,
		height,
		pixelRatio: Math.min(
			window.devicePixelRatio,
			PLUGIN_CAPTURE_MAX_EDGE / Math.max(width, height),
		),
	});
});

/** Everything on a screen, however far it scrolls, without its bar and `data-capture-omit` parts. */
export const renderWholeScreen = (screen: HTMLElement): RenderCapture =>
	Effect.suspend(() => {
		const width = screen.clientWidth;
		const bar = screen.querySelector<HTMLElement>('[data-scroll-obstruction="top"]');
		const paddingTop = bar === null ? 0 : BARLESS_TOP_SPACE;
		const height = screen.scrollHeight - (bar?.offsetHeight ?? 0) + paddingTop;
		return renderElement(screen, {
			width,
			height,
			pixelRatio: Math.min(
				Math.max(window.devicePixelRatio, 2),
				Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
			),
			filter: (node) =>
				!(
					node instanceof Element && node.matches("[data-scroll-obstruction], [data-capture-omit]")
				),
			style: {
				position: "static",
				overflow: "visible",
				...(bar === null ? {} : { paddingTop: `${paddingTop}px` }),
			},
		});
	});
