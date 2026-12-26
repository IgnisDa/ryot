export const resultsLayoutClasses = {
	list: "grid gap-3",
	grid: "grid grid-cols-2 gap-x-3 gap-y-5 @md:grid-cols-3 @xl:grid-cols-4 @3xl:grid-cols-5 @5xl:grid-cols-6 @7xl:grid-cols-7",
};

const sharedRows = "row-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-subgrid";

/** Passes the grid's shared rows through a wrapper to the card inside it. */
export const resultFrameClass = `${sharedRows} *:row-span-2`;

/** A grid frame with a line under the card inside it, in a third shared row. */
export const captionedFrameClass =
	"row-span-3 grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-1 *:first:row-span-2";

/** Raises artwork, or a whole tile, a little under the pointer. */
export const liftClass =
	"transition-transform duration-150 ease-out hover:-translate-y-0.5 motion-reduce:transform-none";

/**
 * A grid card whose two children, artwork and text, take the grid's shared rows. The artwork row is
 * as tall as the tallest artwork beside it, so titles line up whatever shapes a row mixes. Artwork
 * sits at the bottom of that row unless an ancestor sets `--result-art-align`.
 */
export const resultCardClass = `${sharedRows} *:first:[align-self:var(--result-art-align,end)] *:first:transition-transform *:first:duration-150 *:first:ease-out *:first:hover:-translate-y-0.5 motion-reduce:*:first:transform-none`;
