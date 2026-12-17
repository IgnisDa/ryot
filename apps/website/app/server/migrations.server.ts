import { migrate } from "drizzle-orm/postgres-js/migrator";
import { Effect } from "effect";

import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

export const runMigrations = Effect.fn("runMigrations")(function* () {
	yield* fromPromise(() => migrate(getDb(), { migrationsFolder: "app/drizzle/migrations" }));
});
