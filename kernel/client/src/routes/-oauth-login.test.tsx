import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { PublicApi } from "#/api/public";
import type { HostedAuthService } from "#/modules/auth/hosted-service";
import {
	makeOAuthRouteStubs,
	mountRoute,
	signedOAuthQuery,
	systemConfig,
} from "#/routes/-route-fixtures";

const mountLogin = (
	config: ReturnType<typeof systemConfig>,
	hosted: Partial<HostedAuthService["Service"]> = {},
	path = "/oauth/login",
) => {
	let authCalls = 0;
	const requestedOrigins: string[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{
			signInWithOidc: () =>
				Effect.sync(() => {
					authCalls += 1;
				}),
			...hosted,
		},
	);
	mountRoute(path, {
		oauth,
		overrides: Layer.succeed(PublicApi, {
			checkHealth: () => Effect.void,
			getServerCompatibility: () => Effect.die("not used"),
			getSystemConfig: (origin) =>
				Effect.sync(() => {
					requestedOrigins.push(origin);
					return config;
				}),
		}),
	});
	return { requestedOrigins, authCallCount: () => authCalls };
};

describe("Hosted OAuth login", () => {
	it.live(
		"preserves repeated signed parameters through password and two-factor submission",
		() =>
			Effect.gen(function* () {
				const queries: string[] = [];
				mountLogin(
					systemConfig(window.location.origin, { oidcEnabled: false, localAuthDisabled: false }),
					{
						verifyTwoFactor: (_method, _code, oauthQuery) =>
							Effect.sync(() => {
								queries.push(oauthQuery);
							}),
						submitCredentials: ({ oauthQuery }) =>
							Effect.sync(() => {
								queries.push(oauthQuery);
								return { _tag: "TwoFactor", methods: ["totp", "backupCode"] } as const;
							}),
					},
					`/oauth/login?${signedOAuthQuery}`,
				);
				const user = userEvent.setup();
				yield* Effect.promise(() => screen.findByLabelText("Email address"));
				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Email address"), "user@ryot.example"),
				);
				yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "Sup3rSecret"));
				yield* Effect.promise(() => user.keyboard("{Enter}"));
				yield* Effect.promise(() => screen.findByLabelText("Authenticator code"));
				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Authenticator code"), "123456"),
				);
				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Verify" })));
				yield* Effect.promise(() =>
					waitFor(() => expect(queries).toEqual([signedOAuthQuery, signedOAuthQuery])),
				);
			}),
		testTimeout,
	);

	it.live(
		"preserves the raw signed query when starting OIDC",
		() =>
			Effect.gen(function* () {
				const queries: string[] = [];
				mountLogin(
					systemConfig(window.location.origin, { oidcEnabled: true, localAuthDisabled: true }),
					{
						signInWithOidc: (query) =>
							Effect.sync(() => {
								queries.push(query);
							}),
					},
					`/oauth/login?${signedOAuthQuery}`,
				);
				yield* Effect.promise(() => waitFor(() => expect(queries).toEqual([signedOAuthQuery])));
			}),
		testTimeout,
	);

	it.live(
		"shows a configured frontend mismatch without starting authentication",
		() =>
			Effect.gen(function* () {
				const mounted = mountLogin(
					systemConfig("https://configured.example", {
						oidcEnabled: true,
						localAuthDisabled: true,
					}),
				);

				yield* Effect.promise(() => screen.findByText("Wrong server address"));
				expect(
					screen.getByText(
						"This server is configured for https://configured.example. Open that address to sign in.",
					),
				).not.toBeNull();
				expect(mounted.authCallCount()).toBe(0);
			}),
		testTimeout,
	);
});
