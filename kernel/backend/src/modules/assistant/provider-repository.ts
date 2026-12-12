import type { UserId } from "@ryot-io/contract/schema/brands";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import { assistantProvider } from "#schema/tables/assistant";

export class AssistantProviderRepository extends Context.Service<AssistantProviderRepository>()(
	"@ryot-io/kernel-backend/modules/assistant/provider-repository/AssistantProviderRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			return {
				remove: Effect.fn(function* (userId: UserId) {
					yield* session.requireTransaction;
					yield* session.run((db) =>
						db.delete(assistantProvider).where(eq(assistantProvider.userId, userId)),
					);
				}),
				find: Effect.fn(function* (userId: UserId) {
					const [row] = yield* session.run((db) =>
						db.select().from(assistantProvider).where(eq(assistantProvider.userId, userId)),
					);
					return row ?? null;
				}),
				insertMany: Effect.fn(function* (
					rows: ReadonlyArray<typeof assistantProvider.$inferInsert>,
				) {
					yield* session.requireTransaction;
					yield* session.run((db) => insertRows(db, assistantProvider, rows));
				}),
				put: Effect.fn(function* (
					userId: UserId,
					input: Pick<
						typeof assistantProvider.$inferInsert,
						| "api"
						| "model"
						| "baseUrl"
						| "imageInput"
						| "contextWindow"
						| "encryptedApiKey"
						| "maxOutputTokens"
					>,
				) {
					yield* session.requireTransaction;
					yield* session.run((db) =>
						db
							.insert(assistantProvider)
							.values({ ...input, userId })
							.onConflictDoUpdate({
								target: assistantProvider.userId,
								set: { ...input, updatedAt: new Date() },
							}),
					);
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
