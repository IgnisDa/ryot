import { getAuthenticatorName } from "@better-auth/passkey";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { Option, Schema } from "effect";

export const PASSKEY_REAUTHENTICATION_WINDOW_MS = 5 * 60 * 1000;

export const passkeyManagementPaths = new Set([
	"/passkey/delete-passkey",
	"/passkey/update-passkey",
	"/passkey/verify-registration",
	"/passkey/generate-register-options",
]);

const RegisteredPasskey = Schema.Struct({
	id: Schema.String,
	name: Schema.optional(Schema.NullOr(Schema.String)),
	aaguid: Schema.optional(Schema.NullOr(Schema.String)),
});

export const passkeyPolicyPlugin = (): BetterAuthPlugin => ({
	id: "passkey-policy",
	hooks: {
		after: [
			{
				matcher: (ctx) => ctx.path === "/passkey/verify-registration",
				// oxlint-disable-next-line effecttsgo/async-function -- Better Auth middleware is Promise-native.
				handler: createAuthMiddleware(async (ctx) => {
					const registered = Schema.decodeUnknownOption(RegisteredPasskey)(ctx.context.returned);
					if (Option.isNone(registered) || registered.value.name) {
						return undefined;
					}
					const name = getAuthenticatorName(registered.value.aaguid);
					if (name) {
						await ctx.context.adapter.update({
							model: "passkey",
							update: { name },
							where: [{ field: "id", value: registered.value.id }],
						});
					}
					return undefined;
				}),
			},
		],
		before: [
			{
				matcher: (ctx) => passkeyManagementPaths.has(ctx.path ?? ""),
				// oxlint-disable-next-line effecttsgo/async-function -- Better Auth middleware is Promise-native.
				handler: createAuthMiddleware(async (ctx) => {
					const current = await getSessionFromCtx(ctx, {
						disableRefresh: true,
						disableCookieCache: true,
					});
					if (!current) {
						return undefined;
					}
					const impersonationExpiresAt: unknown = Reflect.get(
						current.session,
						"impersonationExpiresAt",
					);
					if (impersonationExpiresAt !== null && impersonationExpiresAt !== undefined) {
						throw APIError.from("FORBIDDEN", {
							code: "PASSKEY_IMPERSONATION_FORBIDDEN",
							message: "Passkeys cannot be managed while impersonating a user.",
						});
					}
					if (
						Date.now() - current.session.createdAt.getTime() >
						PASSKEY_REAUTHENTICATION_WINDOW_MS
					) {
						throw APIError.from("FORBIDDEN", {
							code: "PASSKEY_REAUTHENTICATION_REQUIRED",
							message: "Sign in again to manage passkeys.",
						});
					}
					return ctx.path === "/passkey/generate-register-options"
						? { context: { query: { ...ctx.query, name: current.user.email } } }
						: undefined;
				}),
			},
		],
	},
});
