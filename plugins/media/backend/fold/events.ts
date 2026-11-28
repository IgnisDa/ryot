import { Schema } from "@ryot-app/plugin-backend-sdk/effect";
import type { FoldEventImage } from "@ryot-app/plugin-backend-sdk/folds";

import { consumptionEventSlugs } from "../../shared/consumption-projection";

/** A fold event as history reads and change images both supply it, without ID brands. */
export type FoldEvent = typeof FoldEventImage.Encoded;

/**
 * What a progress event's consumption projection records of the automatic completion the fold last
 * wrote from it: the subject it was written for, the source revision it was written from and whether
 * it is silent.
 */
export const ProgressCompletion = Schema.Struct({
	revision: Schema.Int,
	subject: Schema.String,
	silent: Schema.Boolean,
});
export type ProgressCompletion = typeof ProgressCompletion.Type;

/** A fold event as the subject's history reads return it, with its recorded progress completion. */
export type HistoryEvent = FoldEvent & { readonly completion: null | ProgressCompletion };

export const isConsumption = (event: Pick<FoldEvent, "eventSchemaSlug">) =>
	consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug);

export const sourceRunOf = (event: FoldEvent) => {
	const run = event.properties["sourceRun"];
	return typeof run === "string" ? run : null;
};

/** The occurrence key an automatic completion the fold wrote carries. */
export const completionKeyOf = (event: FoldEvent) => {
	const key = event.properties["completionKey"];
	return event.eventSchemaSlug === "complete" && typeof key === "string" ? key : undefined;
};

export const isExplicitCompletion = (event: FoldEvent) =>
	event.eventSchemaSlug === "complete" && completionKeyOf(event) === undefined;

/** Outside any source run and not an independent item, so it bounds its entity's replay. */
export const isUnsourced = (event: FoldEvent) =>
	sourceRunOf(event) === null && event.eventSchemaSlug !== "item-complete";
