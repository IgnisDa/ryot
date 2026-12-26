import { Schema } from "effect";

/** Marks a request from a frame that may only read, such as a draft preview. */
export const READ_ONLY_FRAME_HEADER = "ryot-read-only-frame";

export class ReadOnlyFrame extends Schema.TaggedError<
	ReadOnlyFrame,
	{ readonly brand: unique symbol }
>()("ReadOnlyFrame", { reason: Schema.Struct({ code: Schema.Literal("read-only-frame") }) }) {}
