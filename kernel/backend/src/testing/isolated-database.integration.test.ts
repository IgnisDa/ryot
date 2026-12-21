import { expect } from "bun:test";

import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { dropTestDatabase, TestDatabaseOwnershipError, testDatabaseTemplate } from "./database";
import { databaseLayer } from "./effect";

layer(databaseLayer)((test) => {
	test.effect(
		"refuses administrator cleanup of a database outside the current file's ownership",
		() =>
			Effect.gen(function* () {
				const template = yield* testDatabaseTemplate;
				assertExitFails(
					yield* Effect.exit(dropTestDatabase(template)),
					new TestDatabaseOwnershipError({ database: template }),
				);
				const session = yield* DatabaseSession;
				const remaining = yield* session.run((db) =>
					db.execute(sql`select datname from pg_database where datname = ${template}`, "objects"),
				);
				expect(remaining).toHaveLength(1);
			}),
	);
});
