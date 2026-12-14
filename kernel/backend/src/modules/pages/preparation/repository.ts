import type {
	ClientPageCompositionIdentity,
	ClientPageCompositionManifest,
} from "@ryot-io/contract/modules/pages/schemas";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

export class PagesRepository extends Context.Service<PagesRepository>()(
	"@ryot-io/kernel-backend/modules/pages/preparation/repository/PagesRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const findComposition = Effect.fn("PagesRepository.findComposition")(function* (
				compositionKey: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select()
						.from(schema.clientPageComposition)
						.where(eq(schema.clientPageComposition.compositionKey, compositionKey))
						.limit(1),
				);
				return row ?? null;
			});

			const createComposition = Effect.fn("PagesRepository.createComposition")(function* (input: {
				readonly compositionKey: string;
				readonly compositionHash: string;
				readonly identity: ClientPageCompositionIdentity;
				readonly manifest: ClientPageCompositionManifest;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.insert(schema.clientPageComposition)
						.values(input)
						.onConflictDoNothing()
						.returning({ compositionKey: schema.clientPageComposition.compositionKey }),
				);
				const existing = row ? null : yield* findComposition(input.compositionKey);
				if (
					!row &&
					(!existing ||
						existing.compositionHash !== input.compositionHash ||
						!jsonValueEquals(existing.identity, input.identity) ||
						!jsonValueEquals(existing.manifest, input.manifest))
				) {
					return yield* Effect.die(new Error("Conflicting immutable client page composition"));
				}
				return row?.compositionKey ?? existing?.compositionKey ?? input.compositionKey;
			});
			return { findComposition, createComposition };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
