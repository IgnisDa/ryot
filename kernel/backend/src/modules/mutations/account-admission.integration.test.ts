import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { makeAccountAdmission } from "./account-admission";

layer(isolatedDatabaseLayer("account_admission_test"))((test) => {
	test.effect(
		"refuses mutations for a retiring or deleted account",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const admission = yield* makeAccountAdmission;
				const account = UserId.make("admitted-account");
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: account, name: account, email: `${account}@example.test` }),
				);
				const refusal = session.transaction(admission.admitAccount(account)).pipe(
					Effect.flip,
					Effect.map((error) => error.message),
				);
				yield* session.run((db) =>
					db.update(tables.user).set({ retiringAt: new Date() }).where(eq(tables.user.id, account)),
				);
				expect(yield* refusal).toBe("Mutation command account is being retired");
				yield* session.run((db) => db.delete(tables.user).where(eq(tables.user.id, account)));
				expect(yield* refusal).toBe("Mutation command belongs to a retired account");
			}),
		testTimeout,
	);
});
