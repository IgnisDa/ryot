import type { PluginRevisionClient } from "@ryot-io/contract/modules/plugins/schemas";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	type PluginClientCatalog,
	pluginClientCatalogEntry,
	pluginClientCatalogRecipe,
	type PluginClientCatalogRow,
} from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Fiber, Layer, Schema } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PluginsApi } from "#/api/plugins";
import type { KernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import { KernelHostServices } from "#/host-services";

export type LoadedPluginCatalog = {
	readonly version: string;
	readonly entries: PluginClientCatalog;
};

export class PluginCatalogError extends Schema.TaggedError<
	PluginCatalogError,
	{ readonly brand: unique symbol }
>()("PluginCatalogError", { cause: Schema.Unknown }) {}

const unavailableRevisionClient: PluginRevisionClient = {
	hasRootRoute: false,
	clientEntities: null,
	assistantStarters: null,
};

export class PluginCatalogService extends Context.Service<PluginCatalogService>()(
	"@ryot-io/kernel-client/modules/plugins/catalog/service/PluginCatalogService",
	{
		make: Effect.gen(function* () {
			const api = yield* PluginsApi;
			type RevisionFetch = Fiber.Fiber<PluginRevisionClient, AuthenticatedApiError>;
			type Revisions = Map<string, RevisionFetch>;
			const revisionsByLogin = new WeakMap<KernelRyotClient, Revisions>();
			// Fetches run detached, so one loader's interruption never cancels a fetch another awaits.
			const revisionClient = Effect.fn("PluginCatalogService.revisionClient")(function* (
				revisions: Revisions,
				scope: ApiScope,
				row: PluginClientCatalogRow,
			) {
				const key = `${scope.serverUrl} ${row.pluginId} ${row.contentHash}`;
				let fetch = revisions.get(key);
				if (fetch === undefined) {
					fetch = yield* api
						.revisionClient(scope, {
							params: {
								pluginId: row.pluginId,
								contentHash: row.contentHash,
								clientBuild: import.meta.env.RYOT_VERSION,
							},
						})
						.pipe(
							Effect.tapError(() => Effect.sync(() => revisions.delete(key))),
							Effect.forkDetach,
						);
					revisions.set(key, fetch);
				}
				return yield* Fiber.join(fetch).pipe(
					Effect.catchTag("AuthenticatedApiError", (error) =>
						Effect.logWarning("Plugin revision client data is unavailable", error).pipe(
							Effect.as(unavailableRevisionClient),
						),
					),
				);
			});

			const load = Effect.fn("PluginCatalogService.load")(
				function* (ryot: KernelRyotClient, scope: ApiScope) {
					const revisions = revisionsByLogin.get(ryot) ?? new Map<string, RevisionFetch>();
					revisionsByLogin.set(ryot, revisions);
					let version: string | undefined;
					const { items: rows } = yield* readAllPages((after) =>
						ryot.data
							.query(pluginClientCatalogRecipe, {}, { pages: { installations: { after } } })
							.pipe(
								Effect.tap((page) =>
									Effect.sync(() => {
										version ??= page.version;
									}),
								),
							),
					);
					const entries = yield* Effect.forEach(
						rows,
						(row) =>
							Effect.map(revisionClient(revisions, scope, row), (client) =>
								pluginClientCatalogEntry(row, client),
							),
						{ concurrency: "unbounded" },
					);
					if (version === undefined) {
						return yield* Effect.die("Plugin catalog loaded without a page");
					}
					return { entries, version } satisfies LoadedPluginCatalog;
				},
				Effect.mapError((cause) => new PluginCatalogError({ cause })),
			);

			return { load };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const pluginCatalogQuery = createRyotHostQuery<
	LoadedPluginCatalog,
	LoadedPluginCatalog,
	KernelHostServices,
	PluginCatalogError
>(
	({ client, hostServices }) =>
		hostServices.runtime.runSync(PluginCatalogService).load(client, hostServices.scope),
	{ cancelOnUnmount: true, initialData: (input) => input, hostServices: KernelHostServices },
);
