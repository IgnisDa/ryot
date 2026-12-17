import {
	AuthorizationContext,
	CurrentUser,
	DemoOperationProtected,
	UserInitializing,
} from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { DbError } from "@ryot-io/contract/errors";
import { AssistantError } from "@ryot-io/contract/modules/assistant/schemas";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AssistantProviderConfiguration } from "./provider-configuration";
import { AssistantService } from "./service";

const command = <A, E, R>(effect: Effect.Effect<A, E, R>, code?: "provider-invalid") =>
	effect.pipe(
		Effect.catch(
			(
				error,
			): Effect.Effect<
				never,
				| AssistantError
				| AuthUnauthorized
				| UserInitializing
				| EntitlementRequired
				| DemoOperationProtected
			> => {
				if (
					error instanceof AssistantError ||
					error instanceof AuthUnauthorized ||
					error instanceof DemoOperationProtected ||
					error instanceof UserInitializing ||
					error instanceof EntitlementRequired
				) {
					return Effect.fail(error);
				}
				if (error instanceof DbError) {
					return Effect.die(error);
				}
				if (code !== undefined) {
					return Effect.fail(new AssistantError({ reason: { code } }));
				}
				return Effect.die(error);
			},
		),
	);

const settleInterrupted = Effect.fn(function* (
	waiting: Parameters<AssistantService["Service"]["settleInterrupted"]>[0],
) {
	yield* (yield* AssistantService).settleInterrupted(waiting);
});
export const AssistantRoutesLive = HttpApiBuilder.group(RyotHttpApi, "assistant", (handlers) => {
	return handlers
		.handle("renameConversation", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantService).renameConversation((yield* CurrentUser).id, payload),
				);
			}),
		)
		.handle("deleteConversation", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantService).deleteConversation(
						(yield* CurrentUser).id,
						payload.conversationId,
					),
				);
			}),
		)
		.handle("revokeConsent", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantProviderConfiguration)
						.revoke((yield* CurrentUser).id, payload.conversationId)
						.pipe(Effect.flatMap(settleInterrupted)),
				);
			}),
		)
		.handle("submit", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command((yield* AssistantService).submit((yield* CurrentUser).id, payload));
			}),
		)
		.handle("interrupt", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantService).interrupt((yield* CurrentUser).id, payload),
				);
			}),
		)
		.handle("decide", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command((yield* AssistantService).decide((yield* CurrentUser).id, payload));
			}),
		)
		.handle("answer", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command((yield* AssistantService).answer((yield* CurrentUser).id, payload));
			}),
		)
		.handle("providerMetadata", () =>
			Effect.gen(function* () {
				return yield* (yield* AssistantProviderConfiguration)
					.metadata((yield* CurrentUser).id)
					.pipe(Effect.orDie);
			}),
		)
		.handle("configureProvider", ({ payload }) =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantProviderConfiguration)
						.configure((yield* CurrentUser).id, (yield* AuthorizationContext).accessClass, payload)
						.pipe(Effect.flatMap(settleInterrupted)),
					"provider-invalid",
				);
			}),
		)
		.handle("deleteProvider", () =>
			Effect.gen(function* () {
				return yield* command(
					(yield* AssistantProviderConfiguration)
						.remove((yield* CurrentUser).id, (yield* AuthorizationContext).accessClass)
						.pipe(Effect.flatMap(settleInterrupted)),
				);
			}),
		);
});
