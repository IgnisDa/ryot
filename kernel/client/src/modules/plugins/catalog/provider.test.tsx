import { describe, expect } from "bun:test";

import {
	PLUGIN_CATALOG_CONNECTED_EVENT,
	PLUGIN_CATALOG_INVALIDATED_EVENT,
} from "@ryot-app/contract/modules/plugins/contract";
import { PluginId, PluginPackageId } from "@ryot-app/contract/schema/brands";
import { RyotProvider } from "@ryot-app/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-app/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-app/ryotql-recipes/plugin-client-catalog";
import { testTimeout } from "@ryot-app/testing/test-timeout";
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
		clientApiVersion: 1,
		homeSavedView: null,
		clientEntities: null,
		assistantStarters: null,
		contentHash: "source-hash",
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
								return loadedPluginCatalog(catalog, "version-2");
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
				connect("version-1");
				send(PLUGIN_CATALOG_INVALIDATED_EVENT);
				yield* Effect.promise(() => waitFor(() => expect(loads).toBe(1)));
				expect(screen.getByText("catalog-revision:1")).toBeTruthy();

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
		"hydrates without a duplicate load and publishes event refreshes",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				let current = initialCatalog;
				const view = makeView(() =>
					Effect.sync(() => {
						loads += 1;
						return current;
					}),
				);

				expect(screen.getByText("catalog:source-hash")).toBeTruthy();
				expect(screen.getByText("catalog-revision:0")).toBeTruthy();
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(true)));
				expect(loads).toBe(0);

				current = loadedPluginCatalog(
					[{ ...catalog[0], contentHash: "updated-source-hash" }],
					"version-2",
				);
				act(() => view.events.send());

				yield* Effect.promise(() => screen.findByText("catalog:updated-source-hash"));
				expect(loads).toBe(1);
				expect(screen.getByText("catalog-revision:1")).toBeTruthy();
				expect(view.events.getSubscriptionCount()).toBe(1);
				view.unmount();
				yield* Effect.promise(() => view.runtime.dispose());
			}),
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
		"interrupts the subscription and prevents refreshes after unmount",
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

				view.unmount();
				yield* Effect.promise(() => waitFor(() => expect(view.events.isSubscribed()).toBe(false)));
				act(() => view.events.send());
				yield* Effect.promise(() => Promise.resolve());

				expect(loads).toBe(0);
				yield* Effect.promise(() => view.runtime.dispose());
			}),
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

	it("requires consumers to be inside the provider", () => {
		expect(() => render(<CatalogConsumer name="outside" />)).toThrow(
			"usePluginCatalog must be used within PluginCatalogProvider",
		);
	});
});
