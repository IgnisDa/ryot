import { describe, expect } from "bun:test";

import type { ContractPayload, ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import type { PluginRevisionClient } from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginThemeSnapshot } from "@ryot-io/plugin-client-contract";
import { createRyotClient } from "@ryot-io/plugin-client-sdk";
import { createTestRyotAdapter } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { promiseRejection } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber, Layer, ManagedRuntime, Schedule } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import {
	makeCollectionsApi,
	makeEntityWatchService,
	makePluginsApi,
	makePublicApi,
	makeRyotQLApi,
	makeUploadsApi,
} from "#/api/ports.test-layer";
import { createKernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import { PluginCatalogError, PluginCatalogService } from "#/modules/plugins/catalog/service";
import type { ThemeStore } from "#/modules/theme/store";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const otherServer: ApiScope = { ...scope, serverUrl: ServerOrigin.make("https://other.example") };
const themeSnapshot: PluginThemeSnapshot = { resolvedMode: "light" };
const theme: ThemeStore = {
	destroy: () => undefined,
	getPreference: () => "light",
	setOverride: () => undefined,
	setPreference: () => undefined,
	subscribe: () => () => undefined,
	getSnapshot: () => themeSnapshot,
};
const row = {
	sortOrder: 0,
	icon: "puzzle",
	health: "ready",
	isHidden: false,
	scope: "system",
	pluginId: "plugin-1",
	packageId: "test/fixture",
	contentHash: "source-hash",
	installationId: "installation-1",
	name: { key: "plugin.name", namespace: "plugin-1" },
} as const;
const revisionClient = {
	hasRootRoute: true,
	assistantStarters: [{ key: "assistant.start" }],
	clientEntities: { item: { createRoute: "/items/new" } },
};
const entry = {
	...row,
	hasRootRoute: true,
	clientEntities: revisionClient.clientEntities,
	assistantStarters: [{ namespace: "plugin-1", key: "assistant.start" }],
};

const page = <Item>(
	items: ReadonlyArray<Item>,
	pageInfo: { readonly hasMore: boolean; readonly nextCursor: null | string },
	version = "catalog-version",
) => ({
	data: {
		installations: { items, type: "rows" as const, pageInfo: { limit: 100, ...pageInfo } },
		catalog: {
			items: [{ version }],
			type: "rows" as const,
			pageInfo: { limit: 1, hasMore: false, nextCursor: null },
		},
	},
});

const makeCatalogRuntime = (
	responses: ReadonlyArray<ContractSuccess<"ryotql", "execute">>,
	fetchRevision: (
		request: ContractRequest<"plugins", "revisionClient">,
	) => Effect.Effect<PluginRevisionClient, AuthenticatedApiError> = () =>
		Effect.succeed(revisionClient),
) => {
	const remaining = [...responses];
	const calls: Array<{ readonly payload: ContractPayload<"ryotql", "execute"> }> = [];
	const revisionRequests: Array<string> = [];
	const api = makeRyotQLApi({
		execute: (_scope, request) => {
			calls.push(request);
			const response = remaining.shift();
			return response === undefined ? Effect.die("no queued response") : Effect.succeed(response);
		},
	});
	const plugins = makePluginsApi({
		revisionClient: (requestScope, request) =>
			Effect.sync(() =>
				revisionRequests.push(`${requestScope.serverUrl} ${request.params.contentHash}`),
			).pipe(Effect.andThen(fetchRevision(request))),
	});
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			api,
			makeCollectionsApi(),
			makeEntityWatchService(),
			makePublicApi(),
			makeUploadsApi(),
			PluginCatalogService.layer.pipe(Layer.provide(plugins)),
		),
	);

	return { calls, runtime, revisionRequests, ryot: createKernelRyotClient(runtime, scope, theme) };
};

describe("plugin catalog service", () => {
	it.live(
		"loads every catalog page through the direct Ryot client adapter at the first page's version",
		() => {
			const nextRow = { ...row, packageId: "test/second", installationId: "installation-2" };
			const first = page([row], { hasMore: true, nextCursor: "next-page" }, "first-version");
			const second = page([nextRow], { hasMore: false, nextCursor: null }, "second-version");
			const { ryot, calls, runtime } = makeCatalogRuntime([first, second]);

			return Effect.gen(function* () {
				const catalog = yield* Effect.promise(() =>
					runtime.runPromise(
						Effect.flatMap(PluginCatalogService, (service) => service.load(ryot, scope)),
					),
				);

				expect(catalog).toEqual<unknown>({
					version: "first-version",
					entries: [
						entry,
						{ ...entry, packageId: "test/second", installationId: "installation-2" },
					],
				});
				expect(ryot.theme.getSnapshot()).toEqual(themeSnapshot);
				expect(calls).toHaveLength(2);
				expect(bindTestRequest(calls[0]?.payload).queries.installations).toMatchObject({
					output: { pagination: { limit: 100 } },
					from: { alias: "installation", table: "pluginInstallation" },
				});
				expect(bindTestRequest(calls[1]?.payload).queries.installations).toMatchObject({
					output: { pagination: { limit: 100, after: "next-page" } },
				});
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"fetches each revision's client data once per server, sharing a fetch in flight",
		() => {
			const response = page([row], { hasMore: false, nextCursor: null });
			const gate = Deferred.makeUnsafe<void>();
			const { ryot, calls, runtime, revisionRequests } = makeCatalogRuntime(
				[response, response, response, response],
				() => Deferred.await(gate).pipe(Effect.as(revisionClient)),
			);
			const load = (loadScope: ApiScope) =>
				Effect.promise(() =>
					runtime.runPromise(
						Effect.flatMap(PluginCatalogService, (service) => service.load(ryot, loadScope)),
					),
				);

			return Effect.gen(function* () {
				const parallel = yield* Effect.forkChild(
					Effect.all([load(scope), load(scope)], { concurrency: "unbounded" }),
				);
				yield* Effect.suspend(() =>
					calls.length === 2 ? Effect.void : Effect.fail("loads have not queried yet"),
				).pipe(Effect.retry(Schedule.spaced("2 millis")));
				yield* Effect.sleep("20 millis");
				yield* Deferred.succeed(gate, undefined);
				const loaded = yield* Fiber.join(parallel);
				expect(loaded.map(({ entries }) => entries)).toEqual<unknown>([[entry], [entry]]);
				expect((yield* load(scope)).entries).toEqual<unknown>([entry]);
				expect((yield* load(otherServer)).entries).toEqual<unknown>([entry]);
				expect(revisionRequests).toEqual([
					`${scope.serverUrl} source-hash`,
					`${otherServer.serverUrl} source-hash`,
				]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"lists a plugin without client data its fetch failed for and retries it on the next load",
		() => {
			const secondRow = {
				...row,
				pluginId: "plugin-2",
				packageId: "test/second",
				contentHash: "second-hash",
				installationId: "installation-2",
			};
			const response = page([row, secondRow], { hasMore: false, nextCursor: null });
			let failures = 1;
			const { ryot, runtime, revisionRequests } = makeCatalogRuntime(
				[response, response],
				(request) =>
					request.params.contentHash === "second-hash" && failures-- > 0
						? Effect.fail(new AuthenticatedApiError({ cause: "offline" }))
						: Effect.succeed(revisionClient),
			);
			const load = () =>
				Effect.promise(() =>
					runtime.runPromise(
						Effect.flatMap(PluginCatalogService, (service) => service.load(ryot, scope)),
					),
				);
			const second = {
				...entry,
				pluginId: "plugin-2",
				packageId: "test/second",
				contentHash: "second-hash",
				installationId: "installation-2",
				assistantStarters: [{ namespace: "plugin-2", key: "assistant.start" }],
			};

			return Effect.gen(function* () {
				expect((yield* load()).entries).toEqual<unknown>([
					entry,
					{ ...second, hasRootRoute: false, clientEntities: null, assistantStarters: null },
				]);
				expect((yield* load()).entries).toEqual<unknown>([entry, second]);
				expect(revisionRequests).toEqual([
					`${scope.serverUrl} source-hash`,
					`${scope.serverUrl} second-hash`,
					`${scope.serverUrl} second-hash`,
				]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"loads the catalog through the Effect client capability",
		() => {
			const calls: unknown[] = [];
			const response = page([row], { hasMore: false, nextCursor: null });
			const ryot = createRyotClient(
				createTestRyotAdapter({
					theme,
					query: (document) => {
						calls.push(document);
						return Effect.succeed(response);
					},
				}),
			);
			const runtime = ManagedRuntime.make(
				PluginCatalogService.layer.pipe(
					Layer.provide(makePluginsApi({ revisionClient: () => Effect.succeed(revisionClient) })),
				),
			);

			return Effect.gen(function* () {
				yield* Effect.promise(() =>
					runtime.runPromise(
						Effect.flatMap(PluginCatalogService, (service) => service.load(ryot, scope)),
					),
				);

				expect(calls).toHaveLength(1);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"rejects a page that claims more rows without a cursor",
		() => {
			const { ryot, runtime } = makeCatalogRuntime([
				page([row], { hasMore: true, nextCursor: null }),
			]);

			const catalog = runtime.runPromise(
				Effect.flatMap(PluginCatalogService, (service) => service.load(ryot, scope)),
			);
			return Effect.map(
				promiseRejection(() => catalog),
				(error) => expect(error).toBeInstanceOf(PluginCatalogError),
			).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
});
