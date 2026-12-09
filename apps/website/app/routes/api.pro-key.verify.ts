import { ProKeyVerification } from "@ryot-io/instance-contract/pro-key";
import { Effect, Option, Schema } from "effect";

import { verifyIssuedProKey } from "~/features/billing/pro-key.server";
import { getProKeyVerifier } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/api.pro-key.verify";

const decodeVerification = Schema.decodeUnknownEffect(ProKeyVerification);
const encodeVerification = Schema.encodeEffect(ProKeyVerification);
const responseHeaders = { "Cache-Control": "no-store" };
const unavailable = () => new Response(null, { status: 503, headers: responseHeaders });
const methodNotAllowed = () =>
	new Response(null, { status: 405, headers: { ...responseHeaders, Allow: "POST" } });

const isCalendarDate = (value: unknown) => {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false;
	}
	const date = new Date(`${value}T00:00:00.000Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const verifyUnkeyKey = Effect.fn(function* (key: string) {
	const client = yield* Effect.try({
		try: getProKeyVerifier,
		catch: (cause) => new WebsiteFailure({ cause }),
	});
	const { data } = yield* fromPromise(() => client.keys.verifyKey({ key }));
	const expiry: unknown = data.meta?.["expiry"];
	if (data.valid && expiry !== undefined && !isCalendarDate(expiry)) {
		return yield* new WebsiteFailure({ cause: "Unkey returned an invalid expiry" });
	}
	return yield* decodeVerification(data.valid ? { expiry, valid: true } : { valid: false });
});

export const loader = () => methodNotAllowed();

export const action = ({ request }: Route.ActionArgs) =>
	runPromise(
		Effect.gen(function* () {
			if (request.method !== "POST") {
				return methodNotAllowed();
			}
			const key = request.headers.get("authorization")?.match(/^Bearer (\S{1,4096})$/i)?.[1];
			if (key === undefined) {
				return new Response(null, { status: 400, headers: responseHeaders });
			}
			const issued = yield* verifyIssuedProKey(key);
			const result = Option.isSome(issued) ? issued.value : yield* verifyUnkeyKey(key);
			return Response.json(yield* encodeVerification(result), { headers: responseHeaders });
		}).pipe(Effect.orElseSucceed(unavailable)),
	);
