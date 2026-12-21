import {
	type AccessClass,
	type BrowserSessionProfile,
	getOAuthEndpoint,
	getOAuthResource,
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_END_SESSION_PATH,
	OAUTH_IMPERSONATION_CLIENT_IDS,
	OAUTH_REVOKE_PATH,
	OAUTH_TOKEN_PATH,
	OAUTH_USERINFO_PATH,
	type OAuthClientId,
	OAuthTokenResponse,
	type OAuthUserInfoResponse as OAuthUserInfo,
	OAuthUserInfoResponse,
	type PendingAuthorization,
	type StoredTokenSet,
	WebOAuthClientId,
} from "@ryot-io/contract/oauth";
import { Context, Effect, Layer, Option, Result, Schema } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { type Authorization, makeAuthorizationState } from "#/modules/auth/authorization";
import { makeBrowserSessionTransport } from "#/modules/auth/browser-session";
import {
	type OAuthFetch,
	postOAuthForm,
	postOAuthFormRequest,
} from "#/modules/auth/oauth-endpoint";
import { OAuthStorage, type OAuthStorageError } from "#/modules/auth/oauth-storage";
import { decodeOAuthTokenClaims } from "#/modules/auth/token-claims";
import { isNativePlatform } from "#/modules/navigation/native-navigation";

const REFRESH_WINDOW_MS = 60_000;
const IdTokenClaims = Schema.Struct({ nonce: Schema.String });

const storedTokenSet = (
	response: OAuthTokenResponse,
	clientId: OAuthClientId,
	current?: StoredTokenSet,
): StoredTokenSet => {
	const refreshToken = response.refresh_token ?? current?.refreshToken;
	const idToken = response.id_token ?? current?.idToken;
	if (!refreshToken || !idToken) {
		throw new Error("OAuth token response did not include the required tokens");
	}
	return {
		idToken,
		clientId,
		refreshToken,
		scope: response.scope,
		tokenType: response.token_type,
		accessToken: response.access_token,
		accessTokenExpiresAt: response.expires_at * 1000,
	};
};

export class OAuthTokenError extends Schema.TaggedError<
	OAuthTokenError,
	{ readonly brand: unique symbol }
>()("OAuthTokenError", {
	cause: Schema.optionalKey(Schema.Unknown),
	reason: Schema.Literals([
		"invalid-grant",
		"invalid-nonce",
		"request-failed",
		"storage-failed",
		"invalid-callback",
		"missing-authorization",
		"authorization-rejected",
	]),
}) {}

const requestFailed = (cause: unknown) => new OAuthTokenError({ cause, reason: "request-failed" });

const fromStorage = <A>(effect: Effect.Effect<A, OAuthStorageError>) =>
	effect.pipe(
		Effect.catchTag("OAuthStorageError", (cause) =>
			Effect.fail(new OAuthTokenError({ cause, reason: "storage-failed" })),
		),
	);

const makeTokenService = (
	storage: OAuthStorage["Service"],
	fetcher: OAuthFetch,
	now: () => number,
	web = false,
): OAuthTokenService["Service"] => {
	const authorization = makeAuthorizationState();
	const browser = makeBrowserSessionTransport(fetcher);
	const refreshCleared = new WeakMap<Authorization, Authorization>();
	const load = Effect.fnUntraced(function* (origin: ServerOrigin) {
		const record = authorization.forServer(origin);
		return yield* record.mutex.withPermit(
			Effect.gen(function* () {
				const before = record.current;
				const stored = yield* storage.getTokenSet(origin);
				return record.isCurrent(before) ? record.observe(stored) : record.current;
			}),
		);
	});
	const removeTokens = (origin: ServerOrigin, cleared: Authorization) => {
		const record = authorization.forServer(origin);
		return record.mutex.withPermit(
			Effect.gen(function* () {
				if (record.isCurrent(cleared)) {
					yield* fromStorage(storage.removeTokenSet(origin));
				}
			}),
		);
	};
	const clearTokens = Effect.fnUntraced(function* (origin: ServerOrigin, current?: Authorization) {
		const record = authorization.forServer(origin);
		if (current && !record.isCurrent(current)) {
			return;
		}
		yield* removeTokens(origin, record.replace(null));
	});
	const clearFromRefresh = (origin: ServerOrigin, originating: Authorization) => {
		const cleared = authorization.forServer(origin).replace(null);
		refreshCleared.set(originating, cleared);
		return cleared;
	};

	const rotate = Effect.fnUntraced(function* (canonical: ServerOrigin, originating: Authorization) {
		const record = authorization.forServer(canonical);
		const current = originating.tokens;
		if (!record.isCurrent(originating)) {
			return null;
		}
		if (!current) {
			return yield* new OAuthTokenError({ reason: "missing-authorization" });
		}
		const response = yield* postOAuthForm(
			fetcher,
			canonical,
			OAUTH_TOKEN_PATH,
			new URLSearchParams({
				client_id: current.clientId,
				grant_type: "refresh_token",
				refresh_token: current.refreshToken,
				resource: getOAuthResource(canonical),
			}),
			OAuthTokenResponse,
		).pipe(
			Effect.catchTags({
				SchemaError: (cause) => Effect.fail(requestFailed(cause)),
				OAuthTransportError: (cause) => Effect.fail(requestFailed(cause)),
				OAuthEndpointError: (cause) =>
					cause.code === "invalid_grant"
						? Effect.gen(function* () {
								if (record.isCurrent(originating)) {
									yield* removeTokens(canonical, clearFromRefresh(canonical, originating));
								}
								return yield* new OAuthTokenError({ cause, reason: "invalid-grant" });
							})
						: Effect.fail(requestFailed(cause)),
			}),
		);
		const tokens = yield* Effect.try({
			catch: requestFailed,
			try: () => storedTokenSet(response, current.clientId, current),
		});
		return yield* record.mutex.withPermit(
			Effect.gen(function* () {
				if (!record.isCurrent(originating)) {
					return null;
				}
				yield* fromStorage(
					storage
						.setTokenSet(canonical, tokens)
						.pipe(Effect.tapError(() => storage.removeTokenSet(canonical))),
				).pipe(
					Effect.tapError(() =>
						Effect.sync(() => {
							if (record.isCurrent(originating)) {
								clearFromRefresh(canonical, originating);
							}
						}),
					),
				);
				if (!record.isCurrent(originating)) {
					return null;
				}
				originating.tokens = tokens;
				return tokens;
			}),
		);
	});

	const accessFor = Effect.fnUntraced(function* (
		origin: ServerOrigin,
		current: Authorization,
		forceRefresh: boolean,
	) {
		if (!current.tokens || !authorization.forServer(origin).isCurrent(current)) {
			return null;
		}
		if (!forceRefresh && current.tokens.accessTokenExpiresAt - now() > REFRESH_WINDOW_MS) {
			return current.tokens.accessToken;
		}
		const refreshed = yield* current.refresh(rotate(origin, current));
		return refreshed?.accessToken ?? null;
	});

	const access: OAuthTokenService["Service"]["access"] = Effect.fn("OAuthTokenService.access")(
		function* (origin: ServerOrigin, forceRefresh?: boolean) {
			const record = authorization.forServer(origin);
			if (web) {
				const current = record.current;
				const result = yield* browser
					.read(origin)
					.pipe(Effect.mapError(requestFailed), Effect.result);
				if (!record.isCurrent(current)) {
					return { authorization: record.current, result: Result.succeed(record.current.browser) };
				}
				if (Result.isFailure(result)) {
					return { result, authorization: current };
				}
				const observed = record.observeBrowser(result.success);
				return { authorization: observed, result: Result.succeed(observed.browser) };
			}
			let refresh = forceRefresh ?? false;
			for (;;) {
				const current = yield* load(origin);
				const result = yield* accessFor(origin, current, refresh).pipe(Effect.result);
				if (record.isCurrent(current)) {
					return { result, authorization: current };
				}
				const cleared = refreshCleared.get(current);
				if (Result.isFailure(result) && cleared !== undefined && record.isCurrent(cleared)) {
					return { result, authorization: cleared };
				}
				refresh = false;
			}
		},
	);

	const userInfo = Effect.fn("OAuthTokenService.userInfo")(function* (
		origin: ServerOrigin,
		current: Authorization,
	) {
		const record = authorization.forServer(origin);
		if (web) {
			return record.isCurrent(current) ? current.browser : null;
		}
		const request = (forceRefresh: boolean) =>
			Effect.gen(function* () {
				const token = yield* accessFor(origin, current, forceRefresh);
				if (!token) {
					return null;
				}
				return yield* Effect.tryPromise({
					catch: requestFailed,
					try: () =>
						fetcher(getOAuthEndpoint(origin, OAUTH_USERINFO_PATH), {
							cache: "no-store",
							credentials: "omit",
							headers: { authorization: `Bearer ${token}` },
						}),
				});
			});
		const first = yield* request(false);
		if (first === null) {
			return null;
		}
		const response = first.status === 401 ? yield* request(true) : first;
		if (!record.isCurrent(current)) {
			return null;
		}
		if (response === null || !response.ok) {
			return yield* new OAuthTokenError({ reason: "request-failed" });
		}
		const payload = yield* Effect.tryPromise({
			catch: requestFailed,
			try: () => response.json() as Promise<unknown>,
		});
		const user = yield* Schema.decodeUnknownEffect(OAuthUserInfoResponse)(payload).pipe(
			Effect.catchTag("SchemaError", (cause) => Effect.fail(requestFailed(cause))),
		);
		if (!record.isCurrent(current) || !current.tokens) {
			return null;
		}
		const accessClass: AccessClass =
			current.tokens.clientId === OAUTH_DEMO_WEB_CLIENT_ID ? "demo" : "standard";
		return { ...user, accessClass };
	});

	const completeAuthorization = Effect.fn("OAuthTokenService.completeAuthorization")(function* (
		origin: ServerOrigin,
		expectedClientIds: readonly PendingAuthorization["clientId"][],
		expectedRedirectUri: string,
		state: string,
		code: string,
	) {
		const pending = yield* storage.getPending(origin, state);
		if (!pending) {
			return yield* new OAuthTokenError({ reason: "missing-authorization" });
		}
		const terminalFailure = (error: OAuthTokenError) =>
			storage.removePending(origin, state).pipe(Effect.andThen(Effect.fail(error)));
		if (
			pending.serverOrigin !== origin ||
			!expectedClientIds.includes(pending.clientId) ||
			pending.redirectUri !== expectedRedirectUri
		) {
			return yield* terminalFailure(new OAuthTokenError({ reason: "invalid-callback" }));
		}
		if (web) {
			const { clientId } = pending;
			const client = Schema.decodeUnknownOption(WebOAuthClientId)(clientId);
			if (Option.isNone(client)) {
				return yield* terminalFailure(new OAuthTokenError({ reason: "invalid-callback" }));
			}
			if (!(yield* storage.takePending(origin, state))) {
				return yield* new OAuthTokenError({ reason: "missing-authorization" });
			}
			const record = authorization.forServer(origin);
			yield* record.mutex.withPermit(
				Effect.gen(function* () {
					yield* browser.exchange(origin, {
						code,
						nonce: pending.nonce,
						clientId: client.value,
						codeVerifier: pending.codeVerifier,
					});
					const profile = yield* browser.read(origin);
					if (profile === null) {
						return yield* new OAuthTokenError({ reason: "missing-authorization" });
					}
					return record.replaceBrowser(profile);
				}).pipe(Effect.mapError(requestFailed)),
			);
			return pending;
		}
		const originating = yield* load(origin);
		const response = yield* postOAuthForm(
			fetcher,
			origin,
			OAUTH_TOKEN_PATH,
			new URLSearchParams({
				code,
				client_id: pending.clientId,
				grant_type: "authorization_code",
				redirect_uri: pending.redirectUri,
				resource: getOAuthResource(origin),
				code_verifier: pending.codeVerifier,
			}),
			OAuthTokenResponse,
		).pipe(
			Effect.catchTags({
				SchemaError: (cause) => terminalFailure(requestFailed(cause)),
				OAuthTransportError: (cause) => Effect.fail(requestFailed(cause)),
				OAuthEndpointError: (cause) => terminalFailure(requestFailed(cause)),
			}),
		);
		const tokens = yield* Effect.try({
			catch: requestFailed,
			try: () => storedTokenSet(response, pending.clientId),
		}).pipe(Effect.catch(terminalFailure));
		const nonce = yield* Option.match(decodeOAuthTokenClaims(tokens.idToken, IdTokenClaims), {
			onSome: (claims) => Effect.succeed(claims.nonce),
			onNone: () => terminalFailure(new OAuthTokenError({ reason: "invalid-nonce" })),
		});
		if (nonce !== pending.nonce) {
			return yield* terminalFailure(new OAuthTokenError({ reason: "invalid-nonce" }));
		}
		if (!(yield* storage.takePending(origin, state))) {
			return yield* new OAuthTokenError({ reason: "missing-authorization" });
		}
		const record = authorization.forServer(origin);
		yield* Effect.uninterruptible(
			record.mutex.withPermit(
				Effect.gen(function* () {
					if (!record.isCurrent(originating)) {
						return yield* new OAuthTokenError({ reason: "missing-authorization" });
					}
					yield* fromStorage(storage.setTokenSet(origin, tokens));
					if (!record.isCurrent(originating)) {
						return yield* new OAuthTokenError({ reason: "missing-authorization" });
					}
					return record.replace(tokens);
				}),
			),
		);
		return pending;
	});

	const rejectAuthorization = Effect.fn("OAuthTokenService.rejectAuthorization")(function* (
		origin: ServerOrigin,
		state: string,
	) {
		const pending = yield* fromStorage(storage.takePending(origin, state));
		return yield* new OAuthTokenError({
			reason: pending ? "authorization-rejected" : "missing-authorization",
		});
	});

	const logoutWeb = (origin: ServerOrigin, clearAuthorization: boolean) => {
		const record = authorization.forServer(origin);
		return record.mutex.withPermit(
			Effect.gen(function* () {
				const session = record.current.browser;
				const url =
					session === null
						? null
						: yield* browser.logout(origin, session.session).pipe(Effect.mapError(requestFailed));
				yield* storage.clearPending(origin);
				// Keep the current login mounted until AuthService navigates to the end-session URL,
				// otherwise router invalidation redirects the active tab to /auth before logout completes.
				if (clearAuthorization || url === null) {
					record.replace(null);
				}
				return url;
			}),
		);
	};

	const logout = Effect.fn("OAuthTokenService.logout")(function* (
		origin: ServerOrigin,
		postLogoutRedirectUri: string,
	) {
		if (web) {
			return yield* logoutWeb(origin, false);
		}
		const originating = yield* load(origin);
		const clearLocal = Effect.gen(function* () {
			if (authorization.forServer(origin).isCurrent(originating)) {
				yield* clearTokens(origin, originating);
				yield* storage.clearPending(origin);
			}
		});
		const current = originating.tokens;
		if (!current) {
			yield* clearLocal;
			return null;
		}
		const impersonating = OAUTH_IMPERSONATION_CLIENT_IDS.some(
			(clientId) => clientId === current.clientId,
		);
		if (!impersonating) {
			yield* Effect.all(
				(
					[
						[current.refreshToken, "refresh_token"],
						[current.accessToken, "access_token"],
					] as const
				).map(([token, tokenTypeHint]) =>
					postOAuthFormRequest(
						fetcher,
						origin,
						OAUTH_REVOKE_PATH,
						new URLSearchParams({
							token,
							client_id: current.clientId,
							token_type_hint: tokenTypeHint,
						}),
					).pipe(Effect.catch(() => Effect.void)),
				),
				{ discard: true },
			);
		}
		const url = new URL(getOAuthEndpoint(origin, OAUTH_END_SESSION_PATH));
		url.search = new URLSearchParams({
			client_id: current.clientId,
			id_token_hint: current.idToken,
			post_logout_redirect_uri: postLogoutRedirectUri,
			...(impersonating ? { state: "impersonation" } : {}),
		}).toString();
		if (!impersonating) {
			yield* clearLocal;
		}
		return url.toString();
	});

	return {
		web,
		access,
		logout,
		userInfo,
		authorization,
		rejectAuthorization,
		completeAuthorization,
		clear: (origin) =>
			web
				? logoutWeb(origin, true).pipe(Effect.ignore)
				: Effect.all([clearTokens(origin).pipe(Effect.ignore), storage.clearPending(origin)], {
						discard: true,
					}),
		accessToken: (origin, forceRefresh) =>
			Effect.flatMap(access(origin, forceRefresh), ({ result }) =>
				Effect.fromResult(
					Result.map(result, (value) => (typeof value === "string" ? value : null)),
				),
			),
	};
};

export class OAuthTokenService extends Context.Service<
	OAuthTokenService,
	{
		readonly web: boolean;
		readonly clear: (origin: ServerOrigin) => Effect.Effect<void>;
		readonly authorization: ReturnType<typeof makeAuthorizationState>;
		readonly rejectAuthorization: (
			origin: ServerOrigin,
			state: string,
		) => Effect.Effect<never, OAuthTokenError>;
		readonly accessToken: (
			origin: ServerOrigin,
			forceRefresh?: boolean,
		) => Effect.Effect<null | string, OAuthTokenError>;
		readonly logout: (
			origin: ServerOrigin,
			postLogoutRedirectUri: string,
		) => Effect.Effect<null | string, OAuthTokenError>;
		readonly userInfo: (
			origin: ServerOrigin,
			authorization: Authorization,
		) => Effect.Effect<
			null | (OAuthUserInfo & { readonly accessClass: AccessClass }),
			OAuthTokenError
		>;
		readonly access: (
			origin: ServerOrigin,
			forceRefresh?: boolean,
		) => Effect.Effect<{
			readonly authorization: Authorization;
			readonly result: Result.Result<null | string | BrowserSessionProfile, OAuthTokenError>;
		}>;
		readonly completeAuthorization: (
			origin: ServerOrigin,
			expectedClientIds: readonly PendingAuthorization["clientId"][],
			expectedRedirectUri: string,
			state: string,
			code: string,
		) => Effect.Effect<PendingAuthorization, OAuthTokenError>;
	}
>()("@ryot-io/kernel-client/modules/auth/token-service/OAuthTokenService") {
	static readonly layer = Layer.effect(
		this,
		Effect.map(OAuthStorage, (storage) =>
			makeTokenService(storage, fetch, Date.now, !isNativePlatform()),
		),
	).pipe(Layer.provide(OAuthStorage.layer));
}

export const oauthTokenServiceLayer = (fetcher: OAuthFetch, now: () => number = Date.now) =>
	Layer.effect(
		OAuthTokenService,
		Effect.map(OAuthStorage, (storage) => makeTokenService(storage, fetcher, now)),
	);
