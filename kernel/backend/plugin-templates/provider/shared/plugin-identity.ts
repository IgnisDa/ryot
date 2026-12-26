import { PluginPackageId } from "@ryot-io/plugin-kit/schema";

export const PLUGIN_PACKAGE_ID = PluginPackageId.make("template/plugin");

export const declaredQuerySource = (query: string) =>
	({ query, scope: "user", kind: "plugin", packageId: PLUGIN_PACKAGE_ID }) as const;
