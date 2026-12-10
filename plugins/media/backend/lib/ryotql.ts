import type { EventReadResult } from "@ryot-io/plugin-kit/ryotql";

export type MediaProgressEvent = Pick<
	EventReadResult["items"][number],
	"id" | "createdAt" | "occurredAt" | "properties"
>;
