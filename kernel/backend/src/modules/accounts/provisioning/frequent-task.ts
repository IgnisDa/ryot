import { Effect } from "effect";

import type { CronTask } from "#modules/scheduler/types";

import { makeUserBootstrapScheduling } from "./scheduling";

export const userBootstrapFrequentTask: CronTask<
	never,
	Effect.Services<typeof makeUserBootstrapScheduling>
> = {
	name: "user-bootstrap-reconcile",
	run: () =>
		Effect.gen(function* () {
			const scheduling = yield* makeUserBootstrapScheduling;
			yield* scheduling.reconcile(100);
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.logError("user bootstrap reconciliation listing failed", cause),
			),
		),
};
