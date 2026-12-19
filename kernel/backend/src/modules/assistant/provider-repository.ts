import type { UserId } from "@ryot-io/contract/schema/brands";
import { generateId } from "better-auth";
import { and, eq, isNull, ne } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import {
	assistantConsent,
	assistantConversation,
	assistantProvider,
} from "#schema/tables/assistant";
import { user } from "#schema/tables/auth";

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
				grant: Effect.fn(function* (userId: UserId, binding: string) {
					const id = generateId();
					yield* session.run((db) =>
						db
							.insert(assistantConsent)
							.values({ id, userId, binding })
							.onConflictDoUpdate({ set: { id, binding }, target: assistantConsent.userId }),
					);
					return id;
				}),
				consent: Effect.fn(function* (userId: UserId, binding: string) {
					const [row] = yield* session.run((db) =>
						db
							.select()
							.from(assistantConsent)
							.where(
								and(eq(assistantConsent.userId, userId), eq(assistantConsent.binding, binding)),
							),
					);
					return row?.id ?? null;
				}),
				screenshots: Effect.fn(function* (userId: UserId, id: string) {
					const rows = yield* session.run((db) =>
						db
							.select({ id: assistantConversation.id })
							.from(assistantConversation)
							.where(
								and(
									eq(assistantConversation.userId, userId),
									eq(assistantConversation.screenshotConsent, id),
								),
							),
					);
					return rows.map((row) => row.id);
				}),
				staleDefaults: (binding: null | string) =>
					session.run((db) =>
						db
							.select({ userId: assistantConsent.userId })
							.from(assistantConsent)
							.innerJoin(user, eq(user.id, assistantConsent.userId))
							.leftJoin(assistantProvider, eq(assistantProvider.userId, assistantConsent.userId))
							.where(
								and(
									isNull(user.retiringAt),
									isNull(assistantProvider.userId),
									binding === null ? undefined : ne(assistantConsent.binding, binding),
								),
							),
					),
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
				revoke: Effect.fn(function* (userId: UserId, conversationId?: string) {
					if (conversationId === undefined) {
						yield* session.run((db) =>
							db.delete(assistantConsent).where(eq(assistantConsent.userId, userId)),
						);
					}
					yield* session.run((db) =>
						db
							.update(assistantConversation)
							.set({ screenshotConsent: null })
							.where(
								and(
									eq(assistantConversation.userId, userId),
									conversationId === undefined
										? undefined
										: eq(assistantConversation.id, conversationId),
								),
							),
					);
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
