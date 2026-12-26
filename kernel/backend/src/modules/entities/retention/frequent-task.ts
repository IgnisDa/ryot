import { Effect } from "effect";

import type { CronTask } from "#modules/scheduler/types";

import { makeEntityGraphCollector } from "./collector";

export const entityGraphFrequentTask: CronTask<
	never,
	Effect.Services<ReturnType<typeof makeEntityGraphCollector>>
> = {
	name: "entity-graph-collection",
	run: () =>
		Effect.gen(function* () {
			const collector = yield* makeEntityGraphCollector();
			yield* collector.runBatch(50);
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.logWarning("entity graph collection batch failed", cause),
			),
		),
};
