import { describe, expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Effect, Result } from "effect";

import { postMigrationStatements } from "#platform/db/post-migration";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "./revision.test-support";

const owner = UserId.make("owner");

describe("immutable plugin revisions", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"rejects a manifest whose sections differ from its revision",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const packageValue = revisionPackage("drift");
					const installed = yield* installRevisionPackage(packageValue, owner);
					const [revision] = yield* session.run((db) =>
						db
							.select()
							.from(tables.pluginRevision)
							.where(eq(tables.pluginRevision.id, installed.revisionId)),
					);
					assert(revision);
					const drifted = yield* Effect.result(
						session.run((db) =>
							db
								.insert(tables.pluginRevision)
								.values({
									...revision,
									id: "drift-revision",
									contentHash: "drift-source",
									client: { exports: {}, homeView: null },
								}),
						),
					);
					assert(Result.isFailure(drifted));
					assert(drifted.failure instanceof DbError);
					expect(drifted.failure.code).toBe("23514");
				}),
			testTimeout,
		);

		test.effect(
			"allows only recording a revision's first activation",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const installed = yield* installRevisionPackage(revisionPackage("activated"), owner);
					const [revision] = yield* session.run((db) =>
						db
							.select()
							.from(tables.pluginRevision)
							.where(eq(tables.pluginRevision.id, installed.revisionId)),
					);
					assert(revision);
					expect(revision.activatedAt).toBeInstanceOf(Date);
					yield* session.run((db) =>
						db
							.insert(tables.pluginRevision)
							.values({
								...revision,
								activatedAt: null,
								id: "staged-revision",
								contentHash: "staged-source",
							}),
					);
					const activate = (id: string, changes: { readonly contentHash?: string } = {}) =>
						Effect.result(
							session.run((db) =>
								db
									.update(tables.pluginRevision)
									.set({ ...changes, activatedAt: sql`now()` })
									.where(eq(tables.pluginRevision.id, id)),
							),
						);
					const refused = [
						yield* activate("staged-revision", { contentHash: "changed-source" }),
						yield* activate(installed.revisionId),
					];
					for (const result of refused) {
						assert(Result.isFailure(result));
						assert(result.failure instanceof DbError);
						expect(result.failure.code).toBe("P0001");
					}
					expect(Result.isSuccess(yield* activate("staged-revision"))).toBe(true);
				}),
			testTimeout,
		);

		test.effect(
			"reinstalls the statement list idempotently",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const installed = yield* installRevisionPackage(revisionPackage("reinstall"), owner);
					for (const statement of [...postMigrationStatements, ...postMigrationStatements]) {
						yield* session.run((db) => db.execute(sql.raw(statement)));
					}
					const updated = yield* Effect.result(
						session.run((db) =>
							db
								.update(tables.pluginRevision)
								.set({ crons: [] })
								.where(eq(tables.pluginRevision.id, installed.revisionId)),
						),
					);
					assert(Result.isFailure(updated));
					assert(updated.failure instanceof DbError);
					expect(updated.failure.code).toBe("P0001");
				}),
			testTimeout,
		);
	});
});
