import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import {
	type ContractClient,
	type ContractProgram,
	makeContractClient,
} from "@ryot-io/contract/client";
import {
	READ_ONLY_FRAME_HEADER,
	ReadOnlyFrame,
} from "@ryot-io/contract/modules/pages/read-only-frame";
import { BROWSER_SESSION_HEADER } from "@ryot-io/contract/oauth";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { isAuthenticationRequired } from "@ryot-io/instance-contract/admin-auth";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";

import { serverApiUrl } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import { usagePlaceHeaders } from "#/modules/analytics/place";
import { markSessionEnded } from "#/modules/auth/session-ended";
import { decodeOAuthTokenIdentity } from "#/modules/auth/token-identity";
import { type OAuthTokenError, OAuthTokenService } from "#/modules/auth/token-service";

import { appHeaders } from "./application-id";
import { contentRestrictionHeaders } from "./content-restriction";

export class AuthenticatedApiError extends Schema.TaggedError<
	AuthenticatedApiError,
	{ readonly brand: unique symbol }
>()("AuthenticatedApiError", { cause: Schema.Unknown }) {}

export const isDemoOperationProtectedError = (
	error: unknown,
): error is AuthenticatedApiError & { readonly cause: DemoOperationProtected } =>
	error instanceof AuthenticatedApiError && error.cause instanceof DemoOperationProtected;

export const isEntitlementRequiredError = (
	error: unknown,
): error is AuthenticatedApiError & { readonly cause: EntitlementRequired } =>
	error instanceof AuthenticatedApiError && error.cause instanceof EntitlementRequired;

export const isReadOnlyFrameError = (
	error: unknown,
): error is AuthenticatedApiError & { readonly cause: ReadOnlyFrame } =>
	error instanceof AuthenticatedApiError && error.cause instanceof ReadOnlyFrame;

type AuthenticatedApiService = {
	readonly authorization: (
		scope: ApiScope,
	) => Effect.Effect<Record<string, string>, AuthenticatedApiError>;
	readonly run: <A, E>(
		scope: ApiScope,
		program: ContractProgram<A, E>,
	) => Effect.Effect<A, AuthenticatedApiError>;
};

export const requestAuthorization = (
	tokens: OAuthTokenService["Service"],
	scope: ApiScope,
	forceRefresh = false,
) =>
	Effect.gen(function* (): Effect.fn.Return<
		null | Record<string, string>,
		OAuthTokenError | AuthenticatedApiError
	> {
		const record = tokens.authorization.forServer(scope.serverUrl);
		const checkLogin = () =>
			scope.loginId === undefined || scope.loginId === record.login.id
				? Effect.void
				: Effect.fail(new AuthenticatedApiError({ cause: "Login ended." }));
		yield* checkLogin();
		if (tokens.web) {
			if (record.current.browser === null || forceRefresh) {
				const { result } = yield* tokens.access(scope.serverUrl);
				yield* Effect.fromResult(result);
			}
			yield* checkLogin();
			const profile = record.current.browser;
			if (profile === null) {
				return null;
			}
			if (profile.sub !== scope.userId) {
				return yield* new AuthenticatedApiError({
					cause: "Browser session does not match the API scope.",
				});
			}
			return { [BROWSER_SESSION_HEADER]: profile.session };
		}
		const token = yield* tokens.accessToken(scope.serverUrl, forceRefresh);
		yield* checkLogin();
		if (token !== null && decodeOAuthTokenIdentity(token)?.sub !== scope.userId) {
			return yield* new AuthenticatedApiError({
				cause: "OAuth token does not match the API scope.",
			});
		}
		return token === null ? null : { authorization: `Bearer ${token}` };
	}).pipe(
		Effect.mapError((cause) =>
			cause instanceof AuthenticatedApiError ? cause : new AuthenticatedApiError({ cause }),
		),
	);

const readOnlyFrameHeaders = (scope: ApiScope): Record<string, string> =>
	scope.readOnlyFrame ? { [READ_ONLY_FRAME_HEADER]: "1" } : {};

export const makeAuthenticatedApi = (
	tokens: OAuthTokenService["Service"],
	http: HttpClient.HttpClient,
): AuthenticatedApiService => ({
	authorization: (scope: ApiScope) =>
		requestAuthorization(tokens, scope).pipe(Effect.map((headers) => headers ?? {})),
	run: <A, E>(scope: ApiScope, program: ContractProgram<A, E>) => {
		const attempt = (forceRefresh: boolean) =>
			Effect.gen(function* () {
				const headers = yield* requestAuthorization(tokens, scope, forceRefresh);
				return yield* makeContractClient(serverApiUrl(scope.serverUrl), {
					...headers,
					...appHeaders(),
					...usagePlaceHeaders(scope),
					...readOnlyFrameHeaders(scope),
					...contentRestrictionHeaders(),
				}).pipe(Effect.flatMap(program), Effect.provideService(HttpClient.HttpClient, http));
			}).pipe(
				Effect.mapError((cause) =>
					cause instanceof AuthenticatedApiError ? cause : new AuthenticatedApiError({ cause }),
				),
			);
		const record = tokens.authorization.forServer(scope.serverUrl);
		const held = record.current;
		return attempt(false).pipe(
			Effect.catchTag("AuthenticatedApiError", (error) => {
				if (!isAuthenticationRequired(error.cause)) {
					return Effect.fail(error);
				}
				if (!tokens.web) {
					return attempt(true);
				}
				// Keeps the login, and with it the open screen, until someone moves on or signs in again.
				if (record.isCurrent(held)) {
					markSessionEnded();
					record.publish(held, { status: "missing" });
				}
				return Effect.fail(error);
			}),
		);
	},
});

export class AuthenticatedApi extends Context.Service<AuthenticatedApi, AuthenticatedApiService>()(
	"@ryot-io/kernel-client/api/authenticated/AuthenticatedApi",
	{
		make: Effect.gen(function* () {
			return makeAuthenticatedApi(yield* OAuthTokenService, yield* HttpClient.HttpClient);
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const bindAuthenticatedGroup =
	<Group extends keyof ContractClient>(api: AuthenticatedApi["Service"], group: Group) =>
	<A, E>(scope: ApiScope, select: (endpoints: ContractClient[Group]) => Effect.Effect<A, E>) =>
		api.run(scope, (client) => select(client[group]));
