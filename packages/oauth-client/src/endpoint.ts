import { getOAuthEndpoint } from "@ryot-io/contract/oauth";
import { Effect, Schema } from "effect";

const OAuthErrorResponse = Schema.Struct({
	error: Schema.String,
	error_description: Schema.optional(Schema.String),
});

export type OAuthFetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

export class OAuthTransportError extends Schema.TaggedError<
	OAuthTransportError,
	{ readonly brand: unique symbol }
>()("OAuthTransportError", { cause: Schema.Unknown }) {}

export class OAuthEndpointError extends Schema.TaggedError<
	OAuthEndpointError,
	{ readonly brand: unique symbol }
>()("OAuthEndpointError", {
	status: Schema.Int,
	code: Schema.String,
	description: Schema.optionalKey(Schema.String),
}) {}

export const readJson = (response: Response) =>
	Effect.tryPromise({
		try: (): Promise<unknown> => response.json(),
		catch: (cause) => new OAuthTransportError({ cause }),
	});

const endpointError = (status: number, payload: unknown) => {
	const decoded = Schema.decodeUnknownOption(OAuthErrorResponse)(payload);
	return new OAuthEndpointError({
		status,
		code: decoded._tag === "Some" ? decoded.value.error : "server_error",
		...(decoded._tag === "Some" && decoded.value.error_description
			? { description: decoded.value.error_description }
			: {}),
	});
};

export const postOAuthForm = (
	fetcher: OAuthFetch,
	origin: string,
	path: string,
	body: Readonly<Record<string, string>>,
) =>
	Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			catch: (cause) => new OAuthTransportError({ cause }),
			try: () =>
				fetcher(getOAuthEndpoint(origin, path), {
					method: "POST",
					cache: "no-store",
					credentials: "omit",
					body: new URLSearchParams(body),
					headers: { "content-type": "application/x-www-form-urlencoded" },
				}),
		});
		if (response.ok) {
			return response;
		}
		const payload = yield* readJson(response).pipe(Effect.orElseSucceed(() => undefined));
		return yield* endpointError(response.status, payload);
	});
