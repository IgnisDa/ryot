import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";

import { catalogMessage } from "../../shared/messages.generated";
import { providerSettings, stringSetting } from "../integrations/provider-settings";
import { pushCollectionEntityToArr } from "../lib/integration-push";
import { kernelCollectionEventTarget, singleAttempt } from "./triggers";

export default defineAutomation({
	name: "sonarr push",
	retry: singleAttempt,
	slug: "media.sonarr-push",
	trigger: {
		executionScope: "user",
		targets: [kernelCollectionEventTarget("add-entity-to-collection")],
		inputProjection: {
			event: { compareProperties: [], properties: ["entitySchemaSlug", "entityId"] },
		},
	},
	run: ({ automation }, host) =>
		pushCollectionEntityToArr(host, automation, {
			label: "Sonarr",
			idField: "tvdbId",
			provider: "sonarr",
			resource: "series",
			entitySchemaSlug: "show",
			providerSlug: "show.tvdb",
			addOptions: { searchForMissingEpisodes: true },
		}),
	integrationProviders: [
		{
			slug: "sonarr",
			name: catalogMessage("integration-provider.sonarr.name"),
			description: catalogMessage("integration-provider.sonarr.description"),
			settingsSchema: providerSettings("sonarr", {
				baseUrl: stringSetting(catalogMessage("property.base-url"), "Sonarr instance URL"),
				apiKey: stringSetting(catalogMessage("property.api-key"), "Sonarr API key", true, true),
				profileId: stringSetting(
					catalogMessage("property.profile-id"),
					"Sonarr quality profile ID",
				),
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
		},
	],
});
