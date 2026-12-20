import type { FoldEventImage } from "@ryot-io/plugin-backend-sdk/folds";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { consumptionEventSlugs } from "../../shared/consumption-projection";

/** A fold event as history reads and change images both supply it, without ID brands. */
export type FoldEvent = typeof FoldEventImage.Encoded;

export const WrittenOutput = Schema.Struct({
	entityId: Schema.String,
	orderKey: Schema.String,
	occurredAt: Schema.String,
	orderCreatedAt: Schema.String,
	sessionEntityId: Schema.NullOr(Schema.String),
	properties: Schema.Record(Schema.String, Schema.Json),
});
export type WrittenOutput = typeof WrittenOutput.Type;

export const ProgressCompletion = Schema.Struct({
	subject: Schema.String,
	written: WrittenOutput,
});
export type ProgressCompletion = typeof ProgressCompletion.Type;

export type HistoryEvent = FoldEvent & { readonly completion: null | ProgressCompletion };

export const isConsumption = (event: Pick<FoldEvent, "eventSchemaSlug">) =>
	consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug);

export const sourceRunOf = (event: FoldEvent) => {
	const run = event.properties["sourceRun"];
	return typeof run === "string" ? run : null;
};

export const completionKeyOf = (event: FoldEvent) => {
	const key = event.properties["completionKey"];
	return event.eventSchemaSlug === "complete" && typeof key === "string" ? key : undefined;
};

export const isExplicitCompletion = (event: FoldEvent) =>
	event.eventSchemaSlug === "complete" && completionKeyOf(event) === undefined;

/** Outside any source run and not an independent item, so it bounds its entity's replay. */
export const isUnsourced = (event: FoldEvent) =>
	sourceRunOf(event) === null && event.eventSchemaSlug !== "item-complete";
