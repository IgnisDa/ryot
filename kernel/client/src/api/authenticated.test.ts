import { describe, expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { READ_ONLY_FRAME_HEADER } from "@ryot-io/contract/modules/pages/read-only-frame";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
	AuthenticatedApiError,
	isDemoOperationProtectedError,
	makeAuthenticatedApi,
} from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeAuthorizationState } from "#/modules/auth/authorization";
import { makeStoredTokenSet } from "#/modules/auth/oauth-storage.test-support";
import type { OAuthTokenService } from "#/modules/auth/token-service";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const unusedHttp = HttpClient.make(() => Effect.die("not used"));
const bearerToken = (sub: string) =>
	`header.${btoa(JSON.stringify({ sub })).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_")}.signature`;
const tokens = (accessToken: OAuthTokenService["Service"]["accessToken"]) =>
	makeOAuthTokenServiceStub({ accessToken });

describe("authenticated API", () => {
	it.live(
		"marks each request from a read-only frame",
		() =>
			Effect.gen(function* () {
				const sent: Array<string | undefined> = [];
				const api = makeAuthenticatedApi(
					tokens(() => Effect.succeed(bearerToken("user-1"))),
					HttpClient.make((request) => {
						sent.push(request.headers[READ_ONLY_FRAME_HEADER]);
						return Effect.succeed(
							HttpClientResponse.fromWeb(
								request,
								new Response(JSON.stringify({ status: "healthy" }), {
									headers: { "content-type": "application/json" },
								}),
							),
						);
					}),
				);
				yield* api.run(scope, (client) => client.system.health());
				yield* api.run({ ...scope, readOnlyFrame: true }, (client) => client.system.health());

				expect(sent[0]).toBeUndefined();
				expect(sent[1]).toBe("1");
			}),
		testTimeout,
	);

	it.live(
		"retries one authentication failure after forcing a refresh",
		() =>
			Effect.gen(function* () {
				const forceRefresh: boolean[] = [];
				let attempts = 0;
				const api = makeAuthenticatedApi(
					tokens((_origin, force = false) => {
						forceRefresh.push(force);
						return Effect.succeed(bearerToken("user-1"));
					}),
					unusedHttp,
				);

				expect(
					yield* api.run(scope, () => {
						attempts += 1;
						return attempts === 1
							? Effect.fail(new AuthUnauthorized({ reason: { code: "authentication-required" } }))
							: Effect.succeed("completed");
					}),
				).toBe("completed");
				expect(forceRefresh).toEqual([false, true]);
				expect(attempts).toBe(2);
			}),
		testTimeout,
	);

	it.live(
		"does not retry a non-authentication failure",
		() =>
			Effect.gen(function* () {
				const api = makeAuthenticatedApi(
					tokens(() => Effect.succeed(bearerToken("user-1"))),
					unusedHttp,
				);
				let attempts = 0;

				expect(
					yield* Effect.flip(
						api.run(scope, () => {
							attempts += 1;
							return Effect.fail(new AuthenticatedApiError({ cause: "offline" }));
						}),
					),
				).toBeDefined();
				expect(attempts).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"preserves a demo operation failure without forcing a token refresh",
		() =>
			Effect.gen(function* () {
				const forceRefresh: boolean[] = [];
				let attempts = 0;
				const protectedOperation = new DemoOperationProtected({
					reason: { code: "demo-operation-protected" },
				});
				const api = makeAuthenticatedApi(
					tokens((_origin, force = false) => {
						forceRefresh.push(force);
						return Effect.succeed(bearerToken("user-1"));
					}),
					unusedHttp,
				);

				const error = yield* Effect.flip(
					api.run(scope, () => {
						attempts += 1;
						return Effect.fail(protectedOperation);
					}),
				);

				expect(forceRefresh).toEqual([false]);
				expect(attempts).toBe(1);
				expect(isDemoOperationProtectedError(error)).toBe(true);
				if (isDemoOperationProtectedError(error)) {
					expect(error.cause).toBe(protectedOperation);
				}
			}),
		testTimeout,
	);

	it.live(
		"does not infer the stored token client from the runtime platform",
		() =>
			Effect.gen(function* () {
				const calls: boolean[] = [];
				const api = makeAuthenticatedApi(
					tokens((_origin, _clientId, force = false) => {
						calls.push(force);
						return Effect.succeed(bearerToken("user-1"));
					}),
					unusedHttp,
				);

				yield* api.run(scope, () => Effect.succeed("completed"));
				expect(calls).toEqual([false]);
			}),
		testTimeout,
	);

	it.live(
		"refuses a token for a different user scope before running the API program",
		() =>
			Effect.gen(function* () {
				let attempts = 0;
				const api = makeAuthenticatedApi(
					tokens(() => Effect.succeed(bearerToken("user-2"))),
					unusedHttp,
				);

				const failure = yield* Effect.flip(
					api.run(scope, () => {
						attempts += 1;
						return Effect.succeed("completed");
					}),
				);

				expect(failure).toMatchObject({ _tag: "AuthenticatedApiError" });
				expect(attempts).toBe(0);
			}),
		testTimeout,
	);

	it.live(
		"refuses credentials from a replacement login for the same user",
		() =>
			Effect.gen(function* () {
				const authorization = makeAuthorizationState();
				const session = authorization.forServer(scope.serverUrl);
				const loginScope = { ...scope, loginId: session.login.id };
				const accessToken = bearerToken(scope.userId);
				const api = makeAuthenticatedApi(
					makeOAuthTokenServiceStub({
						authorization,
						accessToken: () =>
							Effect.sync(() => {
								session.replace(makeStoredTokenSet({ accessToken }));
								return accessToken;
							}),
					}),
					unusedHttp,
				);
				const error = yield* Effect.flip(api.run(loginScope, () => Effect.die("not used")));
				expect(error).toBeInstanceOf(AuthenticatedApiError);
			}),
		testTimeout,
	);
});
