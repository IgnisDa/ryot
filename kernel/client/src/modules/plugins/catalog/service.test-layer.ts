import type { PluginClientCatalog } from "@ryot-app/ryotql-recipes/plugin-client-catalog";
import { Effect, Layer } from "effect";

import { type LoadedPluginCatalog, PluginCatalogService } from "#/modules/plugins/catalog/service";

export const loadedPluginCatalog = (
	entries: PluginClientCatalog,
	version = "catalog-version",
): LoadedPluginCatalog => ({ version, entries });

export const makePluginCatalog = (catalog: PluginClientCatalog) =>
	Layer.succeed(PluginCatalogService, { load: () => Effect.succeed(loadedPluginCatalog(catalog)) });
