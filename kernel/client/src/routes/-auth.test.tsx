import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import type { ServerOrigin } from "#/api/origin";
import type { OAuthLaunchPlan } from "#/modules/auth/oauth-launcher";
import { makePendingAuthorization } from "#/modules/auth/oauth-storage.test-support";
import {
	makeAuthStub,
	makeOAuthRouteStubs,
	mountRoute,
	server,
	unauthenticated,
} from "#/routes/-route-fixtures";

const makePlan = (nativeApplicationId: OAuthLaunchPlan["client"]["nativeApplicationId"]) => {
	const callbackUri = nativeApplicationId
		? `${nativeApplicationId}:/auth/callback`
		: `${server}/auth/callback`;
	const clientId = nativeApplicationId ? "ryot-native" : "ryot-web";
	return {
		codeChallenge: "challenge",
		authorizationUrl: `${server}/api/auth/oauth2/authorize`,
		pending: makePendingAuthorization(server, { clientId, redirectUri: callbackUri }),
		client: {
			clientId,
			callbackUri,
			nativeApplicationId,
			logoutUri: `${server}/auth/logout/callback`,
		},
	} satisfies OAuthLaunchPlan;
};

const mountAuth = (plan: OAuthLaunchPlan, path = "/auth") => {
	const launched: OAuthLaunchPlan[] = [];
	const changedServers: (null | ServerOrigin)[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{},
		{ isNative: plan.client.nativeApplicationId !== null },
		{
			launch: (target) => Effect.sync(() => launched.push(target)),
			prepare: () => Effect.succeed({ plan, _tag: "Ready" } as const),
		},
	);
	const { router } = mountRoute(path, {
		oauth,
		overrides: makeAuthStub(
			{ changeServer: (origin) => Effect.sync(() => changedServers.push(origin)) },
			unauthenticated,
		),
	});
	return { router, launched, changedServers };
};

describe("OAuth launch", () => {
	it.live(
		"opens web sign-in and preserves the requested protected page",
		() =>
			Effect.gen(function* () {
				const plan = makePlan(null);
				const mounted = mountAuth(plan, "/settings/account");

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Opening sign-in" }));
				yield* Effect.promise(() => waitFor(() => expect(mounted.launched).toEqual([plan])));
				expect(mounted.router.state.location.search).toMatchObject({
					redirect: "/settings/account",
				});
				expect(screen.queryByRole("button", { name: "Change server" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"waits for a native tap before opening sign-in",
		() =>
			Effect.gen(function* () {
				const plan = makePlan("io.ryot.app.dev");
				const mounted = mountAuth(plan);

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Sign in to Ryot" }));
				expect(screen.getByText("Server: ryot.example")).not.toBeNull();
				expect(mounted.launched).toEqual([]);

				fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
				yield* Effect.promise(() => waitFor(() => expect(mounted.launched).toEqual([plan])));
			}),
		testTimeout,
	);

	it.live(
		"lets a native user change server before signing in",
		() =>
			Effect.gen(function* () {
				const mounted = mountAuth(makePlan("io.ryot.app.dev"));

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Change server" })),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(mounted.changedServers).toEqual([server])),
				);
				expect(mounted.launched).toEqual([]);
			}),
		testTimeout,
	);
});
