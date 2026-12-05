import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Context, Effect, Layer } from "effect";

import { postMigrationStatements, preMigrationStatements } from "./post-migration";
import { DatabaseSession } from "./session";

const migrateDB = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.requireRoot;

	const run = (statements: ReadonlyArray<string>) =>
		session.transaction(
			Effect.gen(function* () {
				yield* session.run((database) =>
					database.execute(sql`select pg_advisory_xact_lock(hashtext('ryot:immutable-revisions'))`),
				);
				for (const statement of statements) {
					yield* session.run((database) => database.execute(sql.raw(statement)));
				}
			}),
		);

	yield* Effect.logInfo("running database migrations");
	const migrationsFolder = `${process.cwd()}/src/drizzle`;
	yield* run(preMigrationStatements);
	yield* session.run((database) => migrate(database, { migrationsFolder }));
	yield* run(postMigrationStatements);
	yield* Effect.logInfo("database migrations complete");
});

export class MigrationsComplete extends Context.Service<MigrationsComplete>()(
	"@ryot-app/kernel-backend/platform/db/migrate/MigrationsComplete",
	{ make: migrateDB.pipe(Effect.as({ done: true as const })) },
) {
	static readonly layer = Layer.effect(this, this.make);
}
