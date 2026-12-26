import { memoize } from "@ryot-io/ts-utils/lodash";
import { Effect } from "effect";
import postgres from "postgres";

import { getServerVariables } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

const getLocks = memoize(() => postgres(getServerVariables().DATABASE_URL, { max: 4 }));

export const withCustomerLock = <A, E, R>(id: string, work: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const context = yield* Effect.context<R>();
		// Checkpoint writes must commit independently while this connection holds the lock.
		const result = yield* fromPromise(() =>
			getLocks().begin((sql) =>
				Effect.runPromiseExitWith(context)(
					Effect.gen(function* () {
						yield* fromPromise(() => sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
						return yield* work;
					}),
				),
			),
		);
		return yield* result;
	});
