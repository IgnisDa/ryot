import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import type { ServerOrigin } from "#/api/origin";
import type { HostedAuthService } from "#/modules/auth/hosted-service";
import { ServerService } from "#/modules/server/service";
import { makeAuthStub, makeOAuthRouteStubs, mountRoute, server } from "#/routes/-route-fixtures";

type ResetCall = {
	readonly token: string;
	readonly password: string;
	readonly server: ServerOrigin;
};

const makeView = (
	path = "/reset-password?token=reset-secret",
	selected: null | ServerOrigin = server,
	resetPassword: HostedAuthService["Service"]["resetPassword"] = () => Effect.void,
) => {
	const calls: ResetCall[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{
			resetPassword: (origin, token, password) => {
				calls.push({ token, password, server: origin });
				return resetPassword(origin, token, password);
			},
		},
	);
	const view = mountRoute(path, {
		oauth,
		overrides: Layer.mergeAll(
			makeAuthStub({ settledSession: () => Effect.die("OAuth guard must not run") }),
			Layer.succeed(ServerService, {
				connect: () => Effect.void,
				forgetCompatibility: Effect.void,
				selected: Effect.succeed(selected),
				compatibility: () => Effect.die("not used"),
			}),
		),
	});
	return { ...view, calls };
};

const fillPasswords = (password: string, confirmation = password) => {
	const user = userEvent.setup();
	return Effect.runPromise(
		Effect.gen(function* () {
			const input = yield* Effect.promise(() => screen.findByLabelText("New password"));
			yield* Effect.promise(() => user.type(input, password));
			yield* Effect.promise(() =>
				user.type(screen.getByLabelText("Confirm password"), confirmation),
			);
			return user;
		}),
	);
};

describe("Reset password route", () => {
	it.live(
		"validates password length and confirmation before calling the service",
		() =>
			Effect.gen(function* () {
				const view = makeView();
				const user = yield* Effect.promise(() => fillPasswords("short"));

				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Update password" })),
				);
				expect(
					yield* Effect.promise(() => screen.findByText("Password must be at least 8 characters.")),
				).not.toBeNull();
				expect(view.calls).toEqual([]);

				yield* Effect.promise(() => user.clear(screen.getByLabelText("New password")));
				yield* Effect.promise(() => user.clear(screen.getByLabelText("Confirm password")));
				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("New password"), "new-password"),
				);
				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Confirm password"), "different-password"),
				);
				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Update password" })),
				);
				expect(
					yield* Effect.promise(() => screen.findByText("Passwords don't match.")),
				).not.toBeNull();
				expect(view.calls).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"submits the selected server, token, and password and links back to auth",
		() =>
			Effect.gen(function* () {
				const view = makeView();
				const user = yield* Effect.promise(() => fillPasswords("new-password"));

				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Update password" })),
				);
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Password updated" }));
				expect(view.calls).toEqual([{ server, token: "reset-secret", password: "new-password" }]);

				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Sign in" })));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/auth")),
				);
			}),
		testTimeout,
	);

	it.live(
		"redirects a native client without a server through onboarding",
		() => {
			const native = Capacitor.isNativePlatform;
			Capacitor.isNativePlatform = () => true;
			return Effect.gen(function* () {
				const view = makeView("/reset-password?token=reset%20secret", null);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/onboarding")),
				);
				expect(view.router.state.location.search.redirect).toBe(
					"/reset-password?token=reset%20secret",
				);
			}).pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
		},
		testTimeout,
	);
});
