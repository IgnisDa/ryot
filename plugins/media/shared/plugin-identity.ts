import { PluginPackageId } from "@ryot-io/plugin-kit/schema";

export const PLUGIN_PACKAGE_ID = PluginPackageId.make("ryot/media");

export const declaredQuerySource = (query: string) =>
	({ query, kind: "plugin", scope: "system", packageId: PLUGIN_PACKAGE_ID }) as const;
