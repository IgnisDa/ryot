import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { minimumClientVersion } from "@ryot-io/contract/modules/system/version";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { PublicApi, PublicApiError } from "#/api/public";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ClientRelease, ServerService } from "#/modules/server/service";
import { makeClientStorage } from "#/persistence/storage.test-layer";
import { getRouter } from "#/router";
import {
	catalog,
	ClientPageSessionsRouteStubs,
	CustomizeRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makePublicApiStub,
	makeStorageStubLayer,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	server,
	theme,
} from "#/routes/-route-fixtures";

type ServerAnswer = "unreachable" | { readonly version: string };

const makeView = (options: {
	readonly path?: string;
	readonly pending?: Promise<void>;
	readonly selected?: null | ServerOrigin;
	readonly answer: { current: ServerAnswer };
}) => {
	const checks: ServerAnswer[] = [];
	const changedServers: (null | ServerOrigin)[] = [];
	const selection = { current: options.selected === undefined ? server : options.selected };
	const serverService = ServerService.layer.pipe(
		Layer.provide(makeClientStorage({ getServerSelection: Effect.sync(() => selection.current) })),
		Layer.provide(Layer.succeed(ClientRelease, "11.4.0")),
		Layer.provide(
			Layer.succeed(PublicApi, {
				checkHealth: () => Effect.void,
				getSystemConfig: () => Effect.die("not used"),
				getServerCompatibility: () =>
					Effect.gen(function* () {
						const answer = options.answer.current;
						checks.push(answer);
						if (options.pending !== undefined) {
							yield* Effect.promise(() => options.pending ?? Promise.resolve());
						}
						if (answer === "unreachable") {
							return yield* new PublicApiError({ cause: "offline" });
						}
						return {
							version: answer.version,
							minimumClientVersion: minimumClientVersion(answer.version),
						};
					}),
			}),
		),
	);
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub({
				settledSession: () => Effect.die("OAuth guard must not run"),
				changeServer: (origin) =>
					Effect.sync(() => {
						changedServers.push(origin);
						selection.current = null;
					}),
			}),
			InstanceAdminRouteStubs,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makePluginCatalogEventsTestLayer().layer,
			serverService,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
		).pipe(Layer.provideMerge(OAuthRouteStubs), Layer.provideMerge(makeStorageStubLayer())),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [options.path ?? "/reset-password"] }),
	);
	render(<RouterProvider router={router} />);
	return { checks, router, changedServers };
};

const findResetPage = () => screen.findByRole("heading", { name: "Invalid reset link" });

const asNative = <A, E>(effect: Effect.Effect<A, E>) => {
	const native = Capacitor.isNativePlatform;
	Capacitor.isNativePlatform = () => true;
	return effect.pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
};

describe("update required route", () => {
	it.live(
		"lets a native client through to a compatible server and checks it once",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ answer: { current: { version: "v11.5.0" } } });

					yield* Effect.promise(findResetPage);
					yield* Effect.promise(() =>
						view.router.navigate({ to: "/reset-password", search: { token: undefined } }),
					);

					expect(view.router.state.location.pathname).toBe("/reset-password");
					expect(view.checks).toEqual([{ version: "v11.5.0" }]);
				}),
			),
		testTimeout,
	);

	it.live(
		"never checks from the web client",
		() =>
			Effect.gen(function* () {
				const view = makeView({ answer: { current: { version: "v12.0.0" } } });

				yield* Effect.promise(findResetPage);
				expect(view.checks).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"skips the check while no server is selected",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ selected: null, answer: { current: { version: "v12.0.0" } } });

					yield* Effect.promise(findResetPage);
					expect(view.checks).toEqual([]);
				}),
			),
		testTimeout,
	);

	it.live(
		"lets navigation continue when the server can't be checked, without asking again at once",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ answer: { current: "unreachable" } });

					yield* Effect.promise(findResetPage);
					yield* Effect.promise(() =>
						view.router.navigate({ to: "/reset-password", search: { token: undefined } }),
					);

					expect(view.router.state.location.pathname).toBe("/reset-password");
					expect(view.checks).toEqual(["unreachable"]);
				}),
			),
		testTimeout,
	);

	it.live(
		"shows that it is checking the server while the answer is slow",
		() =>
			asNative(
				Effect.gen(function* () {
					const answered = Promise.withResolvers<void>();
					makeView({ pending: answered.promise, answer: { current: { version: "v11.5.0" } } });

					yield* Effect.promise(() =>
						screen.findByRole("heading", { name: "Checking server…" }, { timeout: 3000 }),
					);
					answered.resolve();
					yield* Effect.promise(findResetPage);
				}),
			),
		testTimeout,
	);

	it.live(
		"asks to update the app when the server's major no longer supports it",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ answer: { current: { version: "v12.0.0" } } });

					yield* Effect.promise(() => screen.findByRole("heading", { name: "App update needed" }));
					expect(
						screen.getByText(
							"This server needs a newer version of the app. Update it from your app store.",
						),
					).toBeTruthy();
					expect(view.router.state.location.pathname).toBe("/update-required");
					expect(view.router.state.location.search).toEqual({ redirect: "/reset-password" });
					expect(view.checks).toEqual([{ version: "v12.0.0" }]);
				}),
			),
		testTimeout,
	);

	it.live(
		"asks to update an older server and continues once it is updated",
		() =>
			asNative(
				Effect.gen(function* () {
					const answer: { current: ServerAnswer } = { current: { version: "v11.3.0" } };
					const view = makeView({ answer });

					yield* Effect.promise(() =>
						screen.findByRole("heading", { name: "Server update needed" }),
					);
					expect(
						screen.getByText(
							"This app needs a server running Ryot 11.4.0 or later. Ask your server administrator to update it.",
						),
					).toBeTruthy();

					answer.current = { version: "v11.4.0" };
					yield* Effect.promise(() =>
						userEvent.setup().click(screen.getByRole("button", { name: "Try again" })),
					);
					yield* Effect.promise(findResetPage);
					expect(view.router.state.location.pathname).toBe("/reset-password");
					expect(view.checks).toEqual([{ version: "v11.3.0" }, { version: "v11.4.0" }]);
				}),
			),
		testTimeout,
	);

	it.live(
		"changes server from the update screen",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ answer: { current: { version: "v12.0.0" } } });

					yield* Effect.promise(() => screen.findByRole("heading", { name: "App update needed" }));
					yield* Effect.promise(() =>
						userEvent.setup().click(screen.getByRole("button", { name: "Change server" })),
					);
					yield* Effect.promise(() => screen.findByRole("heading", { name: "Choose a server" }));

					expect(view.router.state.location.pathname).toBe("/onboarding");
					expect(view.changedServers).toEqual([server]);
				}),
			),
		testTimeout,
	);
});
