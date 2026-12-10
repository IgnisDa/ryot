import { Clock, Context, Duration, Effect, Layer, Schema } from "effect";

import { HmacSigner } from "./hmac-signer";

export const DOWNLOAD_TICKET_TTL = Duration.minutes(5);

const SignedTicketClaims = Schema.Struct({
	expiresAt: Schema.Int,
	purpose: Schema.NonEmptyString,
	resource: Schema.NonEmptyString,
	subject: Schema.NullOr(Schema.String),
});

type SignedTicketClaims = typeof SignedTicketClaims.Type;

export class SignedTicketInvalid extends Schema.TaggedError<
	SignedTicketInvalid,
	{ readonly brand: unique symbol }
>()("SignedTicketInvalid", {}) {}

export class SignedTickets extends Context.Service<SignedTickets>()(
	"@ryot-io/kernel-backend/platform/storage/signed-tickets/SignedTickets",
	{
		make: Effect.gen(function* () {
			const signer = yield* HmacSigner;

			const issue = Effect.fn("SignedTickets.issue")(function* (
				input: Omit<SignedTicketClaims, "expiresAt">,
				ttl: Duration.Duration,
			) {
				const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
				const claims: SignedTicketClaims = {
					...input,
					expiresAt: now + Math.floor(Duration.toSeconds(ttl)),
				};
				const payload = yield* Schema.encodeEffect(Schema.fromJsonString(SignedTicketClaims))(
					claims,
				).pipe(Effect.orDie);
				return `${payload}.${yield* signer.sign(payload)}`;
			});

			const verify = Effect.fn("SignedTickets.verify")(function* (
				ticket: string,
				expected: Pick<SignedTicketClaims, "purpose" | "resource">,
			) {
				const separator = ticket.lastIndexOf(".");
				if (separator < 1) {
					return yield* new SignedTicketInvalid();
				}
				const payload = ticket.slice(0, separator);
				const signature = ticket.slice(separator + 1);
				if (!(yield* signer.verify(payload, signature))) {
					return yield* new SignedTicketInvalid();
				}

				const claims = Schema.decodeOption(Schema.fromJsonString(SignedTicketClaims))(payload);
				const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
				if (
					claims._tag === "None" ||
					claims.value.expiresAt <= now ||
					claims.value.purpose !== expected.purpose ||
					claims.value.resource !== expected.resource
				) {
					return yield* new SignedTicketInvalid();
				}
				return claims.value;
			});

			return { issue, verify };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const ticketUrl = (path: string, ticket: string) =>
	`${path}?${new URLSearchParams({ ticket }).toString()}`;
