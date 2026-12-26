import { describe, expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";

import { baseInput, relationshipDatabaseLayer } from "./lifecycle.test-support";
import { RelationshipsRepository } from "./repository";

describe("RelationshipsRepository PostgreSQL", () => {
	layer(relationshipDatabaseLayer())((test) => {
		test.effect(
			"reads its transaction's writes and sees the original relationship after rollback",
			() =>
				Effect.gen(function* () {
					const repository = yield* RelationshipsRepository;
					const session = yield* DatabaseSession;
					const created = yield* repository.createRelationship(new WriteTransaction(), baseInput);
					const found = yield* repository.findRelationship(baseInput);
					assert(found);
					expect(found.id).toBe(created.id);
					yield* session
						.transaction(
							Effect.gen(function* () {
								yield* repository.lockRelationshipMutations([baseInput]);
								yield* repository.updateRelationshipsById(new WriteTransaction(), [
									{
										id: created.id,
										properties: { rank: 5 },
										targetEntityId: created.targetEntityId,
									},
								]);
								expect((yield* repository.findRelationship(baseInput))?.properties).toEqual({
									rank: 5,
								});
								return yield* new DbError({ message: "Rollback fixture" });
							}),
						)
						.pipe(Effect.catchTag("DbError", () => Effect.void));
					expect(yield* repository.findRelationship(baseInput)).toEqual(found);
				}),
			testTimeout,
		);
	});
});
