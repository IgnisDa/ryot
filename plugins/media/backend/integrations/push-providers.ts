import type { AutomationIntegrationProvider } from "@ryot-app/plugin-backend-sdk/automation";

import { catalogMessage } from "../../shared/messages.generated";
import { providerSettings, stringSetting } from "./provider-settings";

export const radarrIntegrationProvider = {
	slug: "radarr",
	name: catalogMessage("integration-provider.radarr.name"),
	description: catalogMessage("integration-provider.radarr.description"),
	settingsSchema: providerSettings("radarr", {
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Radarr instance URL"),
		apiKey: stringSetting(catalogMessage("property.api-key"), "Radarr API key", true, true),
		profileId: stringSetting(catalogMessage("property.profile-id"), "Radarr quality profile ID"),
		rootFolderPath: stringSetting(
			catalogMessage("property.root-folder-path"),
			"Radarr root folder path",
		),
		syncCollectionIds: {
			type: "array",
			label: catalogMessage("property.collections"),
			hint: catalogMessage("property.collections-hint"),
			description: "Collection IDs synchronized to Radarr",
			items: stringSetting(catalogMessage("property.collection-id"), "Collection ID", false),
		},
		tagIds: {
			type: "array",
			description: "Radarr tag IDs",
			label: catalogMessage("property.tag-ids"),
			hint: catalogMessage("property.tag-ids-hint"),
			items: {
				type: "integer",
				description: "Radarr tag ID",
				label: catalogMessage("property.tag-id"),
				hint: catalogMessage("property.tag-id-hint"),
			},
		},
	}),
} satisfies AutomationIntegrationProvider;

export const sonarrIntegrationProvider = {
	slug: "sonarr",
	name: catalogMessage("integration-provider.sonarr.name"),
	description: catalogMessage("integration-provider.sonarr.description"),
	settingsSchema: providerSettings("sonarr", {
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Sonarr instance URL"),
		apiKey: stringSetting(catalogMessage("property.api-key"), "Sonarr API key", true, true),
		profileId: stringSetting(catalogMessage("property.profile-id"), "Sonarr quality profile ID"),
		rootFolderPath: stringSetting(
			catalogMessage("property.root-folder-path"),
			"Sonarr root folder path",
		),
		syncCollectionIds: {
			type: "array",
			label: catalogMessage("property.collections"),
			hint: catalogMessage("property.collections-hint-2"),
			description: "Collection IDs synchronized to Sonarr",
			items: stringSetting(catalogMessage("property.collection-id"), "Collection ID", false),
		},
		tagIds: {
			type: "array",
			description: "Sonarr tag IDs",
			label: catalogMessage("property.tag-ids"),
			hint: catalogMessage("property.tag-ids-hint-2"),
			items: {
				type: "integer",
				description: "Sonarr tag ID",
				label: catalogMessage("property.tag-id"),
				hint: catalogMessage("property.tag-id-hint-2"),
			},
		},
	}),
} satisfies AutomationIntegrationProvider;

export const jellyfinPushIntegrationProvider = {
	entitlement: "pro",
	slug: "jellyfin_push",
	name: catalogMessage("integration-provider.jellyfin-push.name"),
	description: catalogMessage("integration-provider.jellyfin-push.description"),
	settingsSchema: providerSettings("jellyfin_push", {
		username: stringSetting(catalogMessage("property.username"), "Jellyfin username"),
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Jellyfin instance URL"),
		password: stringSetting(catalogMessage("property.password"), "Jellyfin password", false, true),
	}),
} satisfies AutomationIntegrationProvider;
