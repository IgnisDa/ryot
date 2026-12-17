import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { runPromise } from "~/server/runtime.server";

export const loader = () =>
	runPromise(
		Effect.gen(function* () {
			yield* fromPromise(() => getDb().execute(sql`SELECT 1`));
			return new Response("OK");
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.logError("Health check failed:", cause).pipe(
					Effect.as(new Response("Database connection failed", { status: 503 })),
				),
			),
		),
	);
