import { describe, expect } from "bun:test";

import {
	PLUGIN_CATALOG_CONNECTED_EVENT,
	PLUGIN_CATALOG_INVALIDATED_EVENT,
} from "@ryot-io/contract/modules/plugins/contract";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { act, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Layer, ManagedRuntime, Schedule } from "effect";
import type { ReactNode } from "react";

import { ServerOrigin } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import { testHostServices } from "#/host-services.test-support";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";
import { testMessage } from "#/modules/i18n/provider.test-support";
import { makePluginCatalogEventsLayer } from "#/modules/plugins/catalog/events";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { PluginCatalogProvider, usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { PluginCatalogService } from "#/modules/plugins/catalog/service";
import { loadedPluginCatalog } from "#/modules/plugins/catalog/service.test-layer";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		health: "ready",
		isHidden: false,
		scope: "system",
		dataAllowed: true,
		gettingStarted: [],
		createRoutes: null,
		hasRootRoute: false,
		assistantStarters: null,
		contentHash: "source-hash",
		activationId: "activation",
		name: testMessage("Fixture"),
		installationId: "installation-1",
		pluginId: PluginId.make("plugin-1"),
		packageId: PluginPackageId.make("test/fixture"),
	},
];
const ryot = createTestRyotClock();
const initialCatalog = loadedPluginCatalog(catalog, "version-1");

function CatalogConsumer(props: { readonly name: string }) {
	const { refetch, catalog: current, invalidationRevision } = usePluginCatalog();
	return (
		<div>
			<p>{`${props.name}:${current.map((entry) => entry.contentHash).join(",")}`}</p>
			<p>{`${props.name}-revision:${invalidationRevision}`}</p>
			<button type="button" onClick={refetch}>
				{`Refresh ${props.name}`}
			</button>
		</div>
	);
}

const makeView = (
	load: PluginCatalogService["Service"]["load"],
	children: ReactNode = <CatalogConsumer name="catalog" />,
) => {
	const events = makePluginCatalogEventsTestLayer();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(events.layer, Layer.succeed(PluginCatalogService, { load })),
	);
	const tree = (content: ReactNode) => (
		<RyotProvider runtime={ryot.runtime} hostServices={testHostServices(scope, runtime)}>
			<PluginCatalogProvider scope={scope} runtime={runtime} initialCatalog={initialCatalog}>
				{content}
			</PluginCatalogProvider>
		</RyotProvider>
	);
	const view = render(tree(children));
	return {
		...view,
		tree,
		events,
		runtime,
		removeProvider: () => view.rerender(<RyotProvider runtime={ryot.runtime}>{null}</RyotProvider>),
	};
};

const showDocument = (value: DocumentVisibilityState) =>
	act(() => {
		Object.defineProperty(document, "visibilityState", { value, configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
	});

describe("plugin catalog provider", () => {
	it.live(
		"refetches when the stream connects with a version it does not hold, and on invalidation",
		() => {
			let controller: undefined | ReadableStreamDefaultController<Uint8Array>;
			let loads = 0;
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					Layer.succeed(PluginCatalogService, {
						load: () =>
							Effect.sync(() => {
								loads += 1;
								return loadedPluginCatalog(
									[{ ...catalog[0], contentHash: "updated-source-hash" }],
									"version-2",
								);
							}),
					}),
					makePluginCatalogEventsLayer(
						() =>
							Promise.resolve({
								ok: true,
								status: 200,
								body: new ReadableStream<Uint8Array>({
									start: (value) => {
										controller = value;
									},
								}),
							}),
						Schedule.spaced("1 millis"),
					).pipe(
						Layer.provide(
							Layer.succeed(
								OAuthTokenService,
								makeOAuthTokenServiceStub({
									accessToken: () =>
										Effect.succeed(
											`header.${btoa(JSON.stringify({ sub: scope.userId }))}.signature`,
										),
								}),
							),
						),
					),
				),
			);
			const view = render(
				<RyotProvider runtime={ryot.runtime} hostServices={testHostServices(scope, runtime)}>
					<PluginCatalogProvider scope={scope} runtime={runtime} initialCatalog={initialCatalog}>
						<CatalogConsumer name="catalog" />
					</PluginCatalogProvider>
				</RyotProvider>,
			);
			const send = (type: string, data = "") =>
				act(() =>
					controller?.enqueue(new TextEncoder().encode(`event: ${type}\ndata:${data}\n\n`)),
				);
			const connect = (version: string) =>
				send(PLUGIN_CATALOG_CONNECTED_EVENT, ` {"version":"${version}"}`);
			return Effect.gen(function* () {
				yield* Effect.promise(() => waitFor(() => expect(controller).toBeDefined()));
				expect(loads).toBe(0);
				expect(screen.getByText("catalog:source-hash")).toBeTruthy();
				connect("version-1");
				send(PLUGIN_CATALOG_INVALIDATED_EVENT);
				yield* Effect.promise(() => waitFor(() => expect(loads).toBe(1)));
				expect(screen.getByText("catalog-revision:1")).toBeTruthy();
				expect(screen.getByText("catalog:updated-source-hash")).toBeTruthy();

				connect("version-2");
				connect("version-3");
				yield* Effect.promise(() => waitFor(() => expect(loads).toBe(2)));
				yield* Effect.sleep("20 millis");
				expect(loads).toBe(2);
				expect(screen.getByText("catalog-revision:2")).toBeTruthy();
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => view.unmount()).pipe(
						Effect.andThen(Effect.promise(() => runtime.dispose())),
					),
				),
			);
		},
		testTimeout,
	);

	it.live(
		"leaves the catalog to its stream after mutations and connections at the held version",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				const view = makeView(() =>
					Effect.sync(() => {
						loads += 1;
						return initialCatalog;
					}),
				);
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));

				yield* ryot.client.mutationCompleted.refresh;
				act(() => view.events.connect("version-1"));
				yield* Effect.promise(() => ryot.advance(250));

				expect(loads).toBe(0);
				expect(screen.getByText("catalog-revision:0")).toBeTruthy();
				view.unmount();
				yield* Effect.promise(() => view.runtime.dispose());
			}),
		testTimeout,
	);

	it.live(
		"keeps one subscription across child rerenders and multiple consumers",
		() =>
			Effect.gen(function* () {
				const view = makeView(
					() => Effect.die("not used"),
					<>
						<CatalogConsumer name="first" />
						<CatalogConsumer name="second" />
					</>,
				);

				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));
				expect(view.events.getSubscriptionCount()).toBe(1);

				view.rerender(
					view.tree(
						<>
							<CatalogConsumer name="first" />
							<CatalogConsumer name="second" />
							<CatalogConsumer name="third" />
						</>,
					),
				);

				expect(screen.getByText("third:source-hash")).toBeTruthy();
				expect(view.events.getSubscriptionCount()).toBe(1);
				view.unmount();
				yield* Effect.promise(() => view.runtime.dispose());
			}),
		testTimeout,
	);

	it.live(
		"gives its connection back while the document is hidden and catches up when it returns",
		() => {
			const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
			return Effect.gen(function* () {
				const view = makeView(() =>
					Effect.succeed(
						loadedPluginCatalog(
							[{ ...catalog[0], contentHash: "updated-source-hash" }],
							"version-2",
						),
					),
				);
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));

				showDocument("hidden");
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(false)));

				showDocument("visible");
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));
				act(() => view.events.connect("version-2"));
				yield* Effect.promise(() => screen.findByText("catalog:updated-source-hash"));
				view.unmount();
				yield* Effect.promise(() => view.runtime.dispose());
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						if (visibility) {
							Object.defineProperty(document, "visibilityState", visibility);
						} else {
							Reflect.deleteProperty(document, "visibilityState");
						}
					}),
				),
			);
		},
		testTimeout,
	);

	it.live(
		"interrupts an in-flight event refresh when the provider unmounts",
		() =>
			Effect.gen(function* () {
				const started = Deferred.makeUnsafe<void>();
				const cancelled = Deferred.makeUnsafe<void>();
				const view = makeView(() =>
					Effect.acquireRelease(Deferred.succeed(started, undefined), () =>
						Deferred.succeed(cancelled, undefined),
					).pipe(Effect.andThen(Effect.never), Effect.scoped),
				);
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));

				act(() => view.events.send());
				yield* Deferred.await(started);
				view.removeProvider();

				yield* Deferred.await(cancelled);
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(false)));
				yield* Effect.promise(() => view.runtime.dispose());
			}),
		testTimeout,
	);
});
