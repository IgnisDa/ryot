import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";

import type { ManagedPluginInstallation } from "#/modules/plugins/management/service";

export const managedInstallation = (
	overrides: Partial<ManagedPluginInstallation> = {},
): ManagedPluginInstallation => ({
	config: {},
	sortOrder: 0,
	scope: "user",
	icon: "puzzle",
	isHidden: false,
	version: "1.0.0",
	needsUpdate: false,
	isInitialized: true,
	homeSavedView: null,
	configuredSecrets: [],
	health: "incompatible",
	contentHash: "source-hash",
	activationId: "activation",
	installationId: "private-installation",
	pluginId: PluginId.make("private-owner"),
	packageId: PluginPackageId.make("test/whiskey"),
	incompatibilityReason: "package-identity-conflict",
	activeRevisionId: PluginRevisionId.make("revision"),
	configSchema: { fields: {}, unknownKeys: "strict" },
	healthReason: "A system package claims this identity.",
	name: { key: "plugin.name", namespace: "private-owner" },
	description: { key: "plugin.description", namespace: "private-owner" },
	...overrides,
});
