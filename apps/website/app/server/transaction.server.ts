import { Effect } from "effect";

import { getDb } from "./config.server";
import { fromPromise } from "./effect.server";

export type Transaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export const transact = <A, E>(run: (tx: Transaction) => Effect.Effect<A, E>) =>
	Effect.gen(function* () {
		const context = yield* Effect.context();
		return yield* fromPromise(() =>
			getDb().transaction((tx) => Effect.runPromiseWith(context)(run(tx))),
		);
	});
