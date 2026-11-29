import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";

import type { ExecutionMetadata } from "./script-manifest";

export class ExecutionMetadataError extends Schema.TaggedError<
	ExecutionMetadataError,
	{ readonly brand: unique symbol }
>()("ExecutionMetadataError", { message: Schema.String }) {}

/** The run's start instant, failing when the execution metadata does not carry one. */
export const executionStartedAt = Effect.fnUntraced(function* (execution: ExecutionMetadata) {
	if (!execution.startedAt) {
		return yield* new ExecutionMetadataError({
			message: "Sandbox execution startedAt metadata is required",
		});
	}
	return execution.startedAt;
});
