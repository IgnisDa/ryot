import { describe, expect } from "bun:test";

import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import { useRyot, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import type { RyotSchedule } from "@ryot-io/plugin-client-sdk/schedule";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";
import { StrictMode, useEffect } from "react";

import { clientLoginFor } from "#/api/login";
import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { KernelRyotProvider } from "#/api/ryot-client-provider";
import { makeStoredTokenSet } from "#/modules/auth/oauth-storage.test-support";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { getRouter } from "#/router";
import {
	ApplicationRouteStubs,
	catalog,
	ClientPageSessionsRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makePublicApiStub,
	makeUserSettingsStub,
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	server,
	ServerStub,
	StorageStubLayer,
	theme,
} from "#/routes/-route-fixtures";

const scope = { userId: "user-1", serverUrl: server };

const makeRuntime = () =>
	ManagedRuntime.make(
		Layer.mergeAll(
			KernelApiTestLayer,
			ClientPageSessionsRouteStubs,
			ApplicationRouteStubs,
			DeviceRouteStubs,
			ImportsRouteStubs,
			InstanceAdminRouteStubs,
			IntegrationRouteStubs,
			makeAuthStub(),
			makePublicApiStub(),
			makeUserSettingsStub(),
			NotificationChannelRouteStubs,
			PagesApiRouteStubs,
			ProviderAddRouteStubs,
			ManagedAssetRouteStubs,
			ServerStub,
			makePluginCatalog(catalog),
			makePluginCatalogEventsTestLayer().layer,
			pluginBridgeServicesTestLayer,
		).pipe(Layer.provideMerge(OAuthRouteStubs), Layer.provideMerge(StorageStubLayer)),
	);

const makeProbe = () => {
	const starts: Array<{ readonly client: RyotClient; readonly schedule: RyotSchedule }> = [];
	const exits: RyotSchedule[] = [];
	const delayed: RyotSchedule[] = [];
	function Probe() {
		const client = useRyot();
		const schedule = useRyotSchedule();
		useEffect(() => {
			starts.push({ client, schedule });
			schedule.run(
				Effect.sleep(3_600_000).pipe(
					Effect.andThen(Effect.sync(() => delayed.push(schedule))),
					Effect.asVoid,
				),
				() => exits.push(schedule),
			);
		}, [client, schedule]);
		return <div data-testid="runtime-probe" />;
	}
	return { Probe, exits, starts, delayed };
};

describe("committed kernel SDK runtime", () => {
	it.live(
		"prepares a login runtime during preload without mounting its shell",
		() => {
			const runtime = makeRuntime();
			return Effect.gen(function* () {
				const router = getRouter(
					{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
					createMemoryHistory({ initialEntries: ["/auth"] }),
				);
				const matches = yield* Effect.promise(() => router.preloadRoute({ to: "/settings" }));
				const authenticated = matches?.find((match) => match.routeId === "/_authenticated");
				expect(authenticated?.context).toMatchObject({ scope });
				const login = router.options.context.getLogin(scope);
				expect(authenticated?.context).toMatchObject({ login });
				expect(login.tray.getSnapshot().entries).toEqual([]);
				expect(screen.queryByTestId("runtime-probe")).toBeNull();
			}).pipe(Effect.ensuring(runtime.disposeEffect));
		},
		testTimeout,
	);

	it.live(
		"retains the runtime on token rotation and closes it on same-user login replacement",
		() => {
			const runtime = makeRuntime();
			return Effect.gen(function* () {
				const auth = runtime.runSync(OAuthTokenService).authorization.forServer(scope.serverUrl);
				const tokens = (suffix: string) =>
					makeStoredTokenSet({
						accessToken: `header.${btoa(JSON.stringify({ sub: scope.userId, sid: "same-session" }))}.${suffix}`,
					});
				auth.replace(tokens("first"));
				const getLogin = clientLoginFor(runtime, theme, () => undefined);
				const login = getLogin(scope);
				const probe = makeProbe();
				const view = render(
					<KernelRyotProvider login={login} key={login.id}>
						<probe.Probe />
					</KernelRyotProvider>,
				);
				yield* Effect.promise(() => screen.findByTestId("runtime-probe"));
				auth.observe(tokens("refreshed"));
				expect(getLogin(scope)).toBe(login);
				expect(probe.exits).toEqual([]);

				auth.replace(tokens("new-login"));
				yield* Effect.promise(() => waitFor(() => expect(probe.exits).toHaveLength(1)));
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.queryByTestId("runtime-probe")).toBeNull()),
				);

				const next = getLogin(scope);
				view.rerender(
					<KernelRyotProvider login={next} key={next.id}>
						<probe.Probe />
					</KernelRyotProvider>,
				);
				yield* Effect.promise(() => screen.findByTestId("runtime-probe"));
				expect(probe.starts[1]?.client).not.toBe(probe.starts[0]?.client);
				view.unmount();
			}).pipe(Effect.ensuring(runtime.disposeEffect));
		},
		testTimeout,
	);

	it.live(
		"closes scheduled work when the application is disposed with the layout mounted",
		() => {
			const runtime = makeRuntime();
			return Effect.gen(function* () {
				const getLogin = clientLoginFor(runtime, theme, () => undefined);
				const probe = makeProbe();
				const view = render(
					<KernelRyotProvider login={getLogin(scope)}>
						<probe.Probe />
					</KernelRyotProvider>,
				);
				yield* Effect.promise(() => screen.findByTestId("runtime-probe"));
				yield* runtime.disposeEffect;
				expect(probe.exits).toEqual(probe.starts.map((start) => start.schedule));
				expect(probe.delayed).toEqual([]);
				view.unmount();
			}).pipe(Effect.ensuring(runtime.disposeEffect));
		},
		testTimeout,
	);

	it.live(
		"creates a usable runtime after StrictMode effect replay and releases it on unmount",
		() => {
			const runtime = makeRuntime();
			return Effect.gen(function* () {
				const getLogin = clientLoginFor(runtime, theme, () => undefined);
				const probe = makeProbe();
				const view = render(
					<StrictMode>
						<KernelRyotProvider login={getLogin(scope)}>
							<probe.Probe />
						</KernelRyotProvider>
					</StrictMode>,
				);
				yield* Effect.promise(() => screen.findByTestId("runtime-probe"));
				expect(probe.starts.length).toBeGreaterThan(0);
				expect(probe.exits).toEqual([]);
				view.unmount();
				yield* Effect.promise(() =>
					waitFor(() => expect(probe.exits).toHaveLength(probe.starts.length)),
				);
				expect(probe.delayed).toEqual([]);
			}).pipe(Effect.ensuring(runtime.disposeEffect));
		},
		testTimeout,
	);
});
