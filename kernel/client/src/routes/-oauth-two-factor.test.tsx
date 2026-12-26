import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { PublicApi } from "#/api/public";
import type { HostedAuthService } from "#/modules/auth/hosted-service";
import { makeOAuthRouteStubs, mountRoute, systemConfig } from "#/routes/-route-fixtures";

const twoFactorConfig = (origin: string, localAuthDisabled = false) =>
	systemConfig(origin, { oidcEnabled: true, localAuthDisabled });

const mountTwoFactor = (
	path: string,
	hosted: Partial<HostedAuthService["Service"]> = {},
	config = twoFactorConfig(window.location.origin),
) => {
	const calls: string[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{
			signOutHosted: Effect.sync(() => {
				calls.push("sign-out");
			}),
			twoFactorSession: Effect.sync(() => {
				calls.push("session");
				return { twoFactorEnabled: false };
			}),
			submitCredentials: (input) =>
				Effect.sync(() => {
					calls.push(`sign-in:${input.mode}:${input.values.email}`);
					return { _tag: "Authenticated" } as const;
				}),
			...hosted,
		},
	);
	const { router } = mountRoute(path, {
		oauth,
		overrides: Layer.succeed(PublicApi, {
			checkHealth: () => Effect.void,
			getSystemConfig: () => Effect.succeed(config),
			getServerCompatibility: () => Effect.die("not used"),
		}),
	});
	return { calls, router, user: userEvent.setup() };
};

const signIn = (user: ReturnType<typeof userEvent.setup>) =>
	Effect.gen(function* () {
		yield* Effect.promise(() =>
			user.type(screen.getByLabelText("Email address"), "user@ryot.example"),
		);
		yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "Sup3rSecret"));
		yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Sign in" })));
	});

describe("Hosted two-factor management", () => {
	it.live(
		"refuses a mismatched frontend origin before sign-in",
		() =>
			Effect.gen(function* () {
				mountTwoFactor("/oauth/two-factor", {}, twoFactorConfig("https://configured.example"));

				yield* Effect.promise(() => screen.findByText("Wrong server address"));
				expect(screen.queryByLabelText("Password")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"explains that management needs password sign-in",
		() =>
			Effect.gen(function* () {
				mountTwoFactor("/oauth/two-factor", {}, twoFactorConfig(window.location.origin, true));

				yield* Effect.promise(() => screen.findByText("Two-factor authentication unavailable"));
				expect(screen.queryByLabelText("Password")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"signs out and asks to close the window when opened directly",
		() =>
			Effect.gen(function* () {
				const { user, calls, router } = mountTwoFactor("/oauth/two-factor");

				yield* Effect.promise(() => screen.findByLabelText("Password"));
				yield* signIn(user);
				const done = yield* Effect.promise(() => screen.findByRole("button", { name: "Done" }));
				yield* Effect.promise(() => user.click(done));

				yield* Effect.promise(() =>
					screen.findByText("You can close this window and return to Ryot."),
				);
				expect(calls.at(-1)).toBe("sign-out");
				expect(router.state.location.pathname).toBe("/oauth/two-factor");
			}),
		testTimeout,
	);
});
