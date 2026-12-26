import { Effect, Layer } from "effect";

import { UsageObserver } from "#platform/usage";

export const uncountedUsageLayer = Layer.succeed(UsageObserver, {
	wrote: () => Effect.void,
	importEnded: () => Effect.void,
});
