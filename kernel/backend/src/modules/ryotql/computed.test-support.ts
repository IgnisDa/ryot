import { Effect, Layer } from "effect";

import { ComputedQueries, ComputedQueryUnavailable } from "./computed";

export const unavailableComputedQueriesLayer = Layer.succeed(ComputedQueries, {
	run: () => Effect.fail(new ComputedQueryUnavailable()),
});
