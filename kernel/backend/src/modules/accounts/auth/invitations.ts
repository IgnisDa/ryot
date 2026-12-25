import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { APIError } from "better-auth/api";
import { DateTime, Duration, Effect } from "effect";

import type { AppConfigValue } from "#platform/config/service";
import { generateOpaqueTicket } from "#platform/http/opaque-tickets";

import type { AuthRepository } from "./repository";

const INVITATION_LIFETIME = Duration.days(7);

export const isSignUpPath = (path: string | undefined) => path === "/sign-up/email";

const invitationOf = (body: unknown) => {
	const token: unknown =
		typeof body === "object" && body !== null ? Reflect.get(body, "invitation") : undefined;
	return typeof token === "string" ? token : null;
};

const invitationInvalid = () =>
	APIError.from("BAD_REQUEST", {
		code: "INVITATION_INVALID",
		message: "This invitation has expired or was already used.",
	});

/** Links that let one person create an account each, also while registration is closed. */
export const makeInvitations = (args: {
	readonly repository: Pick<
		AuthRepository["Service"],
		"createInvitation" | "invitationExists" | "consumeInvitation"
	>;
	readonly config: Pick<AppConfigValue, "frontendUrl"> & {
		readonly users: Pick<AppConfigValue["users"], "allowRegistration">;
	};
}) => ({
	/** Runs in the transaction that creates the account, so a sign-up that fails keeps the link. */
	consume: Effect.fn("Invitations.consume")(function* (body: unknown) {
		const token = invitationOf(body);
		if (token !== null && !(yield* args.repository.consumeInvitation(sha256Hex(token)))) {
			return yield* Effect.fail(invitationInvalid());
		}
		return undefined;
	}),
	create: Effect.gen(function* () {
		const token = generateOpaqueTicket();
		const expiresAt = DateTime.addDuration(yield* DateTime.now, INVITATION_LIFETIME);
		yield* args.repository.createInvitation(sha256Hex(token), DateTime.toDateUtc(expiresAt));
		return {
			expiresAt: DateTime.formatIso(expiresAt),
			inviteUrl: `${args.config.frontendUrl}/invite?token=${token}`,
		};
	}).pipe(Effect.withSpan("Invitations.create")),
	/** Turns a sign-up away before it can learn which emails have an account. */
	admit: Effect.fn("Invitations.admit")(function* (body: unknown) {
		const token = invitationOf(body);
		if (token !== null) {
			return (yield* args.repository.invitationExists(sha256Hex(token)))
				? undefined
				: yield* Effect.fail(invitationInvalid());
		}
		return args.config.users.allowRegistration
			? undefined
			: yield* Effect.fail(
					APIError.from("BAD_REQUEST", {
						code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
						message: "Email and password sign up is not enabled",
					}),
				);
	}),
});
