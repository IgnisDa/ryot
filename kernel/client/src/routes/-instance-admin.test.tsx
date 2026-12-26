import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AdminApi, AdminApiError, type AdminApiService } from "#/api/admin";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import {
	InstanceAdminSessionService,
	makeInstanceAdminSessionService,
} from "#/modules/instance-admin/session";
import { ServerService } from "#/modules/server/service";
import { makeAuthStub, mountRoute, server } from "#/routes/-route-fixtures";

const makeView = (
	path = "/instance-admin",
	selected: null | typeof server = server,
	adminService: AdminApiService = {
		run: () => Effect.die("not used"),
		download: () => Effect.die("not used"),
	},
) => {
	const sessions = makeInstanceAdminSessionService(() => "god-session");
	const instanceAdmin = Layer.succeed(AdminApi, adminService);
	const session = Layer.succeed(InstanceAdminSessionService, sessions);
	const view = mountRoute(path, {
		overrides: Layer.mergeAll(
			makeAuthStub({ settledSession: () => Effect.die("OAuth guard must not run") }),
			instanceAdmin,
			session,
			Layer.fresh(InstanceAdminService.layer).pipe(
				Layer.provide(instanceAdmin),
				Layer.provide(session),
			),
			Layer.succeed(ServerService, {
				connect: () => Effect.void,
				forgetCompatibility: Effect.void,
				selected: Effect.succeed(selected),
				compatibility: () => Effect.die("not used"),
			}),
		),
	});
	return { ...view, sessions };
};

describe("Server administration route", () => {
	it.live(
		"redirects a native client without a selected server to onboarding with a return path",
		() => {
			const native = Capacitor.isNativePlatform;
			Capacitor.isNativePlatform = () => true;
			return Effect.gen(function* () {
				const view = makeView("/instance-admin/migration-report", null);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/onboarding")),
				);
				expect(view.router.state.location.search.redirect).toBe("/instance-admin/migration-report");
			}).pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
		},
		testTimeout,
	);

	it.live(
		"requires a trimmed token, clears errors on edit, and submits with Enter",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users");
				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));

				yield* Effect.promise(() => user.type(token, "   {Enter}"));
				const alert = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(alert.textContent).toBe("Enter an admin access token.");

				yield* Effect.promise(() => user.type(token, " admin-token "));
				expect(screen.queryByRole("alert")).toBeNull();
				yield* Effect.promise(() => user.type(token, "{Enter}"));

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Users" }));
				expect(
					yield* Effect.promise(() => view.runtime.runPromise(view.sessions.get("god-session"))),
				).toEqual({ origin: server, token: "admin-token" });
				expect(
					screen
						.getAllByRole("link", { name: "Back to settings" })
						.map((link) => link.getAttribute("href")),
				).toEqual(["/settings/administration", "/settings/administration"]);
			}),
		testTimeout,
	);

	it.live(
		"locks, clears the memory session, and shows the token gate again",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users");
				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				yield* Effect.promise(() => user.type(token, "token{Enter}"));
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Users" }));

				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Lock" })));
				yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				expect(screen.queryByRole("alert")).toBeNull();
				yield* Effect.promise(() =>
					waitFor(() =>
						view.runtime.runPromise(
							view.sessions
								.get("god-session")
								.pipe(Effect.map((session) => expect(session).toBeNull())),
						),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"relocks on an unauthorized request with an invalid-token message that editing clears",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users", server, {
					download: () => Effect.die("not used"),
					run: () =>
						Effect.fail(
							new AdminApiError({
								cause: new AuthUnauthorized({ reason: { code: "admin-access-required" } }),
							}),
						),
				});

				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				yield* Effect.promise(() => user.type(token, "token{Enter}"));
				const alert = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(alert.textContent).toBe("The admin access token is invalid or expired.");
				yield* Effect.promise(() =>
					waitFor(() =>
						view.runtime.runPromise(
							view.sessions
								.get("god-session")
								.pipe(Effect.map((session) => expect(session).toBeNull())),
						),
					),
				);

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Admin access token"), "replacement"),
				);
				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);
});
