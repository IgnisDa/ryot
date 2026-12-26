import { afterEach, expect } from "bun:test";

import { PluginId } from "@ryot-io/contract/schema/brands";
import { testText } from "@ryot-io/kernel-messages/testing";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { type HostedTestQueryRequest, mountHostedTestScreen } from "#/host-screen.test-support";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { PluginCatalogProvider } from "#/modules/plugins/catalog/provider";
import {
	loadedPluginCatalog,
	makePluginCatalog,
} from "#/modules/plugins/catalog/service.test-layer";

import { hit, record, settings } from "./fixtures.test-support";
import { LibraryPicker } from "./library-picker";

const cleanups: Array<() => Promise<unknown>> = [];

const rows = (items: readonly unknown[], nextCursor: null | string = null) => ({
	items,
	type: "rows",
	pageInfo: { limit: 20, nextCursor, hasMore: nextCursor !== null },
});

const mountPicker = (
	search: (after: string | undefined) => Effect.Effect<unknown, RyotClientError>,
) => {
	const catalogRuntime = ManagedRuntime.make(makePluginCatalogEventsTestLayer().layer);
	const view = mountHostedTestScreen(
		<PluginCatalogProvider
			runtime={catalogRuntime}
			initialCatalog={loadedPluginCatalog([])}
			scope={{ userId: "user-1", serverUrl: ServerOrigin.make("https://example.test") }}
		>
			<LibraryPicker
				onClose={() => undefined}
				onChosen={() => undefined}
				title={testText("Pick an item")}
			/>
		</PluginCatalogProvider>,
		{
			layer: Layer.mergeAll(
				makePluginCatalog([]),
				makeAuthenticatedApiStub({
					applications: {
						arrangement: () =>
							Effect.succeed({
								active: [],
								catalog: [],
								revision: 1,
								selection: null,
								applicationId: "application-1",
							}),
					},
				}),
			),
			query: ({ pages, source }: HostedTestQueryRequest) =>
				source.kind === "savedView"
					? search(pages?.["librarySearch"]?.after).pipe(
							Effect.map((librarySearch) => ({ data: { librarySearch } })),
						)
					: Effect.succeed({
							data: {
								savedViews: rows([
									record("items", {
										settings: {
											...settings,
											subject: {
												entityAlias: "entity",
												schemas: [
													{
														slug: "item",
														owner: { kind: "plugin", pluginId: PluginId.make("plugin") },
													},
												],
											},
										},
									}),
								]),
							},
						}),
		},
	);
	cleanups.push(
		() => view.dispose(),
		() => catalogRuntime.dispose(),
	);
	return view;
};

afterEach(() => Promise.all(cleanups.splice(0).map((cleanup) => cleanup())));

it.live(
	"searches again after a failure and loads the matches past the first page",
	() =>
		Effect.gen(function* () {
			let reads = 0;
			mountPicker((after) => {
				reads += 1;
				if (reads === 1) {
					return Effect.fail(new RyotClientError({ reason: "transport" }));
				}
				return Effect.succeed(
					after === undefined
						? rows(
								Array.from({ length: 20 }, (_, index) => hit(`First ${index}`)),
								"next",
							)
						: rows([hit("Second")]),
				);
			});
			yield* Effect.promise(() => screen.findByText("Couldn't load your library."));
			expect(screen.queryByText("Your library is empty")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			yield* Effect.promise(() => screen.findByText("First 0"));
			fireEvent.click(screen.getByRole("button", { name: "Load more" }));
			yield* Effect.promise(() => screen.findByText("Second"));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()),
			);
			expect(screen.getByText("First 0")).toBeTruthy();
		}),
	testTimeout,
);
