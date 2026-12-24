import type { UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

export const provisionAccount = Effect.fnUntraced(function* (userId: UserId) {
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.user)
			.values({ id: userId, name: userId, email: `${userId}@example.test` })
			.onConflictDoNothing(),
	);
});
