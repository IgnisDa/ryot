import { expect } from "bun:test";

import { testTimeout } from "@ryot-app/testing/test-timeout";
import { slugify } from "@ryot-app/ts-utils/slug";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { testPgClientLayer } from "#testing/database";

import { DatabaseSession } from "./db/session";
import { slugSql } from "./slug";

const inputs = [
	"Café & Co",
	"  Hello_World  ",
	"--Already--slugged--",
	"Tabs\tand\nnewlines",
	"ÄÖÜ 2024 Review!",
	"___",
];

layer(Layer.effect(DatabaseSession, DatabaseSession.make).pipe(Layer.provide(testPgClientLayer())))(
	(test) => {
		test.effect(
			"normalizes names in SQL exactly as slugify does",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					for (const input of inputs) {
						const { rows } = yield* session.run((db) =>
							db.execute<{ readonly slug: string }>(
								sql`select ${slugSql(sql`${input}::text`)} as slug`,
							),
						);
						expect(rows).toEqual([{ slug: slugify(input) }]);
					}
				}),
			testTimeout,
		);
	},
);
