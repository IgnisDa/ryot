import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";

import type {
	ManagedPluginInstallation,
	PendingPluginActivation,
	PluginWorkspace,
} from "#/modules/plugins/management/service";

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

export const pendingActivation = (
	overrides: Partial<PendingPluginActivation> = {},
): PendingPluginActivation => ({
	source: "push",
	reviewRevision: 2,
	id: "pending-activation",
	createdAt: "2026-12-01T00:00:00.000Z",
	pluginId: PluginId.make("private-owner"),
	review: {
		impact: [],
		baseCatalogs: {},
		activeVersion: "1.0.0",
		changes: [{ kind: "site", origin: "https://api.example.com" }],
		catalogs: {
			en: testCatalog("unused", {
				"plugin.name": "Whiskey Shelf",
				"plugin.description": "Tracks tastings.",
			}).catalog,
		},
		metadata: {
			icon: "puzzle",
			version: "1.1.0",
			name: { key: "plugin.name" },
			description: { key: "plugin.description" },
			packageId: PluginPackageId.make("test/whiskey"),
		},
	},
	...overrides,
});

export const lockedPublisher = { canChange: false, publisher: "test" };

export const pluginWorkspace = (overrides: Partial<PluginWorkspace> = {}): PluginWorkspace => ({
	icon: "puzzle",
	draftRevision: 3,
	isActivated: true,
	nameCatalogs: null,
	pluginId: PluginId.make("private-owner"),
	packageId: PluginPackageId.make("test/whiskey"),
	name: { key: "plugin.name", namespace: "private-owner" },
	build: {
		isActive: false,
		status: "built",
		contentHash: "draft-hash",
		preview: {
			draftRevision: 3,
			pluginId: PluginId.make("private-owner"),
			revisionId: PluginRevisionId.make("draft-revision"),
		},
	},
	...overrides,
});
