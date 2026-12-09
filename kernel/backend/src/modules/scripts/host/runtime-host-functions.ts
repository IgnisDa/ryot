import { unknownToMessage } from "@ryot-io/contract/errors";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import { isJsonValue } from "@ryot-io/contract/schema/json";
import type { httpCallOptionsSchema } from "@ryot-io/plugin-backend-sdk/core";
import { httpCallResponseSchema } from "@ryot-io/plugin-backend-sdk/core";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { sandboxHostEffect, sandboxHostFailure } from "@ryot-io/sandbox/host/invocation";
import {
	SANDBOX_LIMITS,
	sandboxCacheKeyError,
	sandboxCacheTtlError,
	sandboxCacheValueError,
	sandboxHttpRequestBodyError,
} from "@ryot-io/sandbox/protocol/limits";
import { Cause, Clock, Duration, Effect, Match, Option, Predicate, Schema } from "effect";
import {
	FetchHttpClient,
	HttpClient,
	HttpClientError,
	HttpClientRequest,
	type HttpClientResponse,
	HttpMethod,
} from "effect/http";

import type {
	ScriptHostImplementationMap,
	ScriptRunInput,
} from "#modules/scripts/authorization/capabilities";
import { sandboxRunUserId } from "#modules/scripts/host/execution-context";
import { EgressDenied } from "#platform/egress/http-client";
import { ServerRun } from "#platform/server-run";
import { TransientValues } from "#platform/transient-values";

import { readSandboxByteLimitedText } from "./stream-utils";

type BunRequestInit = RequestInit & { tls: { rejectUnauthorized: boolean } };
const insecureRequestInit: BunRequestInit = { tls: { rejectUnauthorized: false } };
const defaultHeaders = { "User-Agent": "Ryot ( https://github.com/ignisda/ryot )" };

export type RuntimeSandboxHostImplementationMap = Pick<
	ScriptHostImplementationMap,
	"httpCall" | "getCachedValue" | "setCachedValue" | "getPersistentValue" | "claimPersistentValue"
>;

const persistentClaimEnvelopeSchema = Schema.Struct({
	value: Schema.Unknown,
	owner: Schema.NullOr(Schema.String),
});
export const encodePersistentClaimEnvelope = Schema.encodeUnknownEffect(
	Schema.fromJsonString(persistentClaimEnvelopeSchema),
);
const decodePersistentClaimEnvelope = Schema.decodeUnknownEffect(
	Schema.fromJsonString(persistentClaimEnvelopeSchema),
);

// A request that may have reached the server carries `external-uncertain` so the kernel can refuse
// to auto-retry it unless the hook declared run-ID idempotency.
const CERTAIN_HTTP_FAILURE_REASONS = new Set(["EncodeError", "InvalidUrlError"]);

const httpRequestFailure = (error: unknown) => {
	if (
		error instanceof HttpClientError.HttpClientError &&
		error.reason.cause instanceof EgressDenied
	) {
		return { data: { code: "destination-denied" }, message: "httpCall destination is not allowed" };
	}
	const certain =
		error instanceof HttpClientError.HttpClientError &&
		CERTAIN_HTTP_FAILURE_REASONS.has(error.reason._tag);
	return {
		message: unknownToMessage(error),
		...(certain ? {} : { data: { code: "external-uncertain" } }),
	};
};

export const readSandboxHttpResponseText = (response: HttpClientResponse.HttpClientResponse) =>
	readSandboxByteLimitedText(
		response.stream,
		SANDBOX_LIMITS.http.responseBytes,
		`httpCall response body exceeds ${SANDBOX_LIMITS.http.responseBytes} bytes`,
	);

type SandboxCacheTtl = { readonly label: string; readonly seconds: number };

const sandboxCacheInputError = (fnName: string, key: string, ttl?: SandboxCacheTtl) => {
	const keyError = sandboxCacheKeyError(fnName, key);
	if (keyError) {
		return keyError;
	}
	return ttl === undefined ? null : sandboxCacheTtlError(fnName, ttl.seconds, ttl.label);
};

const sandboxCacheInputGuard = <A, E>(
	fnName: string,
	key: string,
	effect: () => Effect.Effect<A, E>,
	ttl?: SandboxCacheTtl,
) => {
	const error = sandboxCacheInputError(fnName, key, ttl);
	return error ? sandboxHostFailure(error) : effect();
};

const encodeSandboxCacheValue = (fnName: string, value: unknown) =>
	Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(value).pipe(
		Effect.mapError(() => `${fnName} value must be JSON-serializable`),
		Effect.flatMap((serialized) => {
			const valueError = sandboxCacheValueError(fnName, serialized);
			return valueError ? Effect.fail(valueError) : Effect.succeed(serialized);
		}),
	);

export const applySandboxHttpRequestInit = <A, E, R>(
	effect: Effect.Effect<A, E, R>,
	allowInsecureConnections: boolean | undefined,
) =>
	allowInsecureConnections
		? effect.pipe(Effect.provideService(FetchHttpClient.RequestInit, insecureRequestInit))
		: effect;

// Redirects are followed by hand so every hop is classified before it is requested.
const withManualRedirects = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.flatMap(Effect.serviceOption(FetchHttpClient.RequestInit), (init) =>
		effect.pipe(
			Effect.provideService(FetchHttpClient.RequestInit, {
				...Option.getOrElse(init, () => ({})),
				redirect: "manual",
			}),
		),
	);

const SANDBOX_HTTP_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
	"cookie",
	"authorization",
	"proxy-authorization",
]);
const REQUEST_BODY_HEADERS: ReadonlySet<string> = new Set([
	"content-type",
	"content-location",
	"content-encoding",
	"content-language",
]);

export const SANDBOX_HTTP_REDIRECT_STOPPED_MESSAGE =
	"httpCall redirect target requires durable rate-limit admission";

export const SandboxHttpHop = Schema.Struct({
	url: Schema.String,
	method: Schema.String,
	body: Schema.optional(Schema.String),
	idempotent: Schema.optional(Schema.Boolean),
	headers: Schema.Record(Schema.String, Schema.String),
	allowInsecureConnections: Schema.optional(Schema.Boolean),
	hop: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: SANDBOX_HTTP_REDIRECT_HOPS })),
});
export type SandboxHttpHop = typeof SandboxHttpHop.Type;

/** A hop the classifier stopped; it stays in the host and never reaches scripts. */
export const SandboxHttpRedirect = Schema.TaggedStruct("redirected", { next: SandboxHttpHop });

const HttpHopResult = Schema.Union([
	Schema.TaggedStruct("completed", { result: httpCallResponseSchema }),
	SandboxHttpRedirect,
]);
/** `follow` only for a hop proven unmatched by rate-limit policy; `stop` otherwise. */
export type SandboxHttpClassify = (url: string) => Effect.Effect<"stop" | "follow">;

/** Refuses a URL the run's script may not call. */
export type SandboxHttpPermit = (
	input: ScriptRunInput,
	url: string,
) => Effect.Effect<void, SandboxHostError>;

type HttpHopResult = typeof HttpHopResult.Type;

type SandboxHttpOptions = typeof httpCallOptionsSchema.Type;

export const prepareSandboxHttpRequest = (
	method: string,
	url: string,
	options: undefined | SandboxHttpOptions,
): Effect.Effect<SandboxHttpHop, SandboxHostError> => {
	if (!method.trim()) {
		return sandboxHostFailure("httpCall expects a non-empty method string");
	}
	if (!url.trim()) {
		return sandboxHostFailure("httpCall expects a non-empty URL string");
	}
	const bodyError = sandboxHttpRequestBodyError(options?.body);
	if (bodyError) {
		return sandboxHostFailure(bodyError);
	}
	if (Object.keys(options?.headers ?? {}).some((name) => name.toLowerCase() === "host")) {
		return sandboxHostFailure("httpCall may not set the Host header");
	}
	return sandboxHostEffect(
		Effect.gen(function* () {
			const requestUrl = yield* Effect.try({
				try: () => new URL(url),
				catch: () => "httpCall URL is invalid",
			});
			const httpMethod = yield* Match.value(method.trim().toUpperCase()).pipe(
				Match.when(HttpMethod.isHttpMethod, (m) => Effect.succeed(m)),
				Match.orElse(() => Effect.fail("httpCall method is not a valid HTTP method")),
			);
			return {
				hop: 0,
				method: httpMethod,
				url: requestUrl.toString(),
				headers: { ...defaultHeaders, ...options?.headers },
				...(options?.body === undefined ? {} : { body: options.body }),
				...(options?.idempotent === undefined ? {} : { idempotent: options.idempotent }),
				...(options?.allowInsecureConnections === undefined
					? {}
					: { allowInsecureConnections: options.allowInsecureConnections }),
			};
		}),
	);
};

// Fetch redirect semantics: 303 and POST under 301/302 become GET without a body, and credentials
// never cross origins.
const redirectRequest = (
	current: SandboxHttpHop,
	status: number,
	location: string,
): Effect.Effect<SandboxHttpHop, SandboxHostError> =>
	Effect.gen(function* () {
		const target = yield* Effect.try({
			try: () => new URL(location, current.url),
			catch: () => "httpCall redirect location is invalid",
		});
		if (target.protocol !== "http:" && target.protocol !== "https:") {
			return yield* Effect.fail("httpCall redirect location is not an HTTP(S) URL");
		}
		const method =
			(status === 303 && current.method !== "GET" && current.method !== "HEAD") ||
			((status === 301 || status === 302) && current.method === "POST")
				? "GET"
				: current.method;
		const crossOrigin = target.origin !== new URL(current.url).origin;
		const headers = Object.fromEntries(
			Object.entries(current.headers).filter(([name]) => {
				const lower = name.toLowerCase();
				return (
					!(crossOrigin && CREDENTIAL_HEADERS.has(lower)) &&
					!(method !== current.method && REQUEST_BODY_HEADERS.has(lower))
				);
			}),
		);
		const { body, ...request } = current;
		return {
			...request,
			method,
			headers,
			hop: current.hop + 1,
			url: target.toString(),
			...(method === current.method && body !== undefined ? { body } : {}),
		};
	}).pipe(sandboxHostEffect);

const sendSandboxHttpHop = (
	httpClient: HttpClient.HttpClient,
	current: SandboxHttpHop,
	classify: SandboxHttpClassify,
) =>
	Effect.gen(function* () {
		const method = current.method;
		if (!HttpMethod.isHttpMethod(method)) {
			return yield* sandboxHostFailure("httpCall method is not a valid HTTP method");
		}
		let outgoing = HttpClientRequest.make(method)(current.url);
		if (current.body !== undefined) {
			outgoing = HttpClientRequest.bodyText(current.body)(outgoing);
		}
		outgoing = outgoing.pipe(HttpClientRequest.setHeaders(current.headers));
		const response = yield* applySandboxHttpRequestInit(
			withManualRedirects(httpClient.execute(outgoing)),
			current.allowInsecureConnections,
		).pipe(Effect.mapError(httpRequestFailure));
		const location = response.headers["location"];
		if (REDIRECT_STATUSES.has(response.status) && location !== undefined) {
			if (current.hop >= SANDBOX_HTTP_REDIRECT_HOPS) {
				return yield* sandboxHostFailure(
					`httpCall exceeded ${SANDBOX_HTTP_REDIRECT_HOPS} redirects`,
				);
			}
			const next = yield* redirectRequest(current, response.status, location);
			return (yield* classify(next.url)) === "stop"
				? { next, _tag: "redirected" as const }
				: { next, _tag: "followed" as const };
		}
		const body = yield* readSandboxHttpResponseText(response).pipe(
			Effect.mapError((error) =>
				Predicate.isString(error) ? { message: error } : httpRequestFailure(error),
			),
		);
		const result = { body, status: response.status, headers: { ...response.headers } };
		if (response.status < 200 || response.status >= 300) {
			return yield* Effect.fail({ data: result, message: `HTTP ${response.status}` });
		}
		return { result, _tag: "completed" as const };
	});

/**
 * Sends the prepared hop, following only redirects `classify` proves unmatched; a stopped hop is
 * returned unrequested so the caller can admit it. Every hop's URL must pass `permit` before it is
 * requested, and the time `permit` takes does not count against the request timeout.
 */
export const executeSandboxHttp = (
	request: SandboxHttpHop,
	classify: SandboxHttpClassify,
	permit: SandboxHttpPermit,
	input: ScriptRunInput,
): Effect.Effect<HttpHopResult, SandboxHostError, HttpClient.HttpClient> =>
	Effect.gen(function* () {
		const httpClient = yield* HttpClient.HttpClient;
		let current = request;
		let remainingMs = SANDBOX_LIMITS.http.timeoutMs;
		for (;;) {
			yield* permit(input, current.url);
			const startedAtMs = yield* Clock.currentTimeMillis;
			const sent = yield* sendSandboxHttpHop(httpClient, current, classify).pipe(
				Effect.timeoutOrElse({
					duration: Duration.millis(Math.max(remainingMs, 0)),
					orElse: () =>
						Effect.fail(
							httpRequestFailure(
								new Cause.TimeoutError(
									`httpCall timed out after ${SANDBOX_LIMITS.http.timeoutMs} ms`,
								),
							),
						),
				}),
			);
			if (sent._tag !== "followed") {
				return sent;
			}
			remainingMs -= (yield* Clock.currentTimeMillis) - startedAtMs;
			current = sent.next;
		}
	});

const cacheScope = (input: ScriptRunInput) => {
	const pluginScope = input.principal.pluginRevision
		? (["plugin", input.principal.pluginRevision.id] as const)
		: (["kernel"] as const);
	let operationScope: readonly [string, string];
	if (input.principal.providerId !== null) {
		operationScope = ["provider", input.principal.providerId];
	} else if (input.principal.pluginRevision) {
		operationScope = ["script", input.principal.scriptSlug];
	} else {
		operationScope = ["kernel", input.principal.scriptSlug];
	}
	return [sandboxRunUserId(input), pluginScope, operationScope] as const;
};

export const sandboxPersistentCacheKey = (
	userId: null | string,
	pluginScope: readonly ["kernel"] | readonly ["plugin", string],
	operationScope: readonly [string, string],
	key: string,
) => `sandbox:cache:${identityTupleKey(userId, pluginScope, operationScope, key.trim())}`;

const persistentKey = (input: ScriptRunInput, key: string) =>
	sandboxPersistentCacheKey(...cacheScope(input), key);

export const makeRuntimeSandboxApiFunctions = (
	classify: SandboxHttpClassify,
	permit: SandboxHttpPermit,
): Effect.Effect<
	RuntimeSandboxHostImplementationMap,
	never,
	ServerRun | TransientValues | HttpClient.HttpClient
> =>
	Effect.gen(function* () {
		const values = yield* TransientValues;
		const serverRun = yield* ServerRun;
		const httpClient = yield* HttpClient.HttpClient;
		const runKey = (input: ScriptRunInput, key: string) =>
			`sandbox:cache:run:${serverRun.id}:${identityTupleKey(
				...cacheScope(input),
				input.principal.pluginRevision?.revisionId ?? input.principal.contentHash,
				input.principal.pluginRevision?.configRevisionId ?? null,
				key.trim(),
			)}`;

		return {
			// Inline and live calls cannot wait for admission, so a stopped redirect fails the call.
			httpCall: (input, method, url, options) =>
				prepareSandboxHttpRequest(method, url, options).pipe(
					Effect.flatMap((request) => executeSandboxHttp(request, classify, permit, input)),
					Effect.provideService(HttpClient.HttpClient, httpClient),
					Effect.flatMap((outcome) =>
						outcome._tag === "completed"
							? Effect.succeed(outcome.result)
							: sandboxHostFailure(SANDBOX_HTTP_REDIRECT_STOPPED_MESSAGE),
					),
				),
			setCachedValue: (input, key, value, expiry) =>
				sandboxCacheInputGuard(
					"setCachedValue",
					key,
					() =>
						encodeSandboxCacheValue("setCachedValue", value).pipe(
							Effect.flatMap((serialized) =>
								values
									.set(runKey(input, key), serialized, Duration.seconds(expiry))
									.pipe(Effect.as(null), Effect.mapError(unknownToMessage)),
							),
							sandboxHostEffect,
						),
					{ label: "expiry", seconds: expiry },
				),
			getPersistentValue: (input, key) =>
				sandboxCacheInputGuard("getPersistentValue", key, () =>
					Effect.uninterruptible(values.get(persistentKey(input, key))).pipe(
						Effect.mapError(unknownToMessage),
						Effect.flatMap((stored) =>
							stored === null
								? Effect.succeed(null)
								: decodePersistentClaimEnvelope(stored).pipe(
										Effect.flatMap(({ value }) =>
											isJsonValue(value)
												? encodeSandboxCacheValue("getPersistentValue", value).pipe(
														Effect.as(value),
													)
												: Effect.fail("getPersistentValue: stored value is not valid JSON"),
										),
										Effect.mapError(() => "getPersistentValue: stored claim is invalid"),
									),
						),
						sandboxHostEffect,
					),
				),
			getCachedValue: (input, key) =>
				sandboxCacheInputGuard("getCachedValue", key, () =>
					Effect.uninterruptible(values.get(runKey(input, key))).pipe(
						Effect.mapError(unknownToMessage),
						Effect.flatMap((cached) => {
							if (cached === null) {
								return Effect.succeed(null);
							}
							const valueError = sandboxCacheValueError("getCachedValue", cached, "stored value");
							if (valueError) {
								return Effect.fail(valueError);
							}
							return Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(cached).pipe(
								Effect.filterOrFail(
									isJsonValue,
									() => "getCachedValue: stored value is not valid JSON",
								),
								Effect.mapError(() => "getCachedValue: stored value is not valid JSON"),
							);
						}),
						sandboxHostEffect,
					),
				),
			claimPersistentValue: (input, key, value, ttlSeconds) =>
				sandboxCacheInputGuard(
					"claimPersistentValue",
					key,
					() => {
						const storedKey = persistentKey(input, key);

						return Effect.gen(function* () {
							yield* encodeSandboxCacheValue("claimPersistentValue", value);
							const serialized = yield* encodePersistentClaimEnvelope({
								value,
								owner: input.workflowExecutionId ? input.executionId : null,
							}).pipe(
								Effect.mapError(() => "claimPersistentValue value must be JSON-serializable"),
							);

							const stored = yield* values
								.setIfAbsent(storedKey, serialized, Duration.seconds(ttlSeconds))
								.pipe(Effect.mapError(unknownToMessage));
							if (stored) {
								return { claimed: true } as const;
							}

							const existing = yield* Effect.uninterruptible(values.get(storedKey)).pipe(
								Effect.mapError(unknownToMessage),
							);
							if (existing === null) {
								return { value: null, claimed: false };
							}
							return yield* decodePersistentClaimEnvelope(existing).pipe(
								Effect.map(({ owner, value: storedValue }) =>
									owner !== null && owner === input.executionId
										? ({ claimed: true } as const)
										: ({
												claimed: false as const,
												value: isJsonValue(storedValue) ? storedValue : null,
											} as const),
								),
								Effect.orElseSucceed(() => ({ value: null, claimed: false as const })),
							);
						}).pipe(sandboxHostEffect);
					},
					{ label: "TTL", seconds: ttlSeconds },
				),
		};
	});
