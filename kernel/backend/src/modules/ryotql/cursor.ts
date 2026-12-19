import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";

import { HmacSigner } from "#platform/storage/hmac-signer";

export const cursorError = () => new RyotQLBadRequest({ reason: { code: "invalid-cursor" } });

export const sealCursor = (purpose: string, value: unknown) =>
	encodeJsonOrDie(value).pipe(
		Effect.flatMap((json) =>
			Effect.gen(function* () {
				const payload = Buffer.from(json).toString("base64url");
				const signature = yield* (yield* HmacSigner).sign(`${purpose}:${payload}`);
				return `${payload}.${signature}`;
			}),
		),
	);

export const openCursor = Effect.fn("openRyotQLCursor")(function* (
	purpose: string,
	cursor: string,
) {
	const [payload, signature, extra] = cursor.split(".");
	if (
		payload === undefined ||
		signature === undefined ||
		extra !== undefined ||
		!(yield* (yield* HmacSigner).verify(`${purpose}:${payload}`, signature)) ||
		!/^[A-Za-z0-9_-]+$/.test(payload)
	) {
		return yield* cursorError();
	}
	const bytes = Buffer.from(payload, "base64url");
	if (bytes.toString("base64url") !== payload) {
		return yield* cursorError();
	}
	return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
		bytes.toString("utf8"),
	).pipe(Effect.mapError(cursorError));
});
