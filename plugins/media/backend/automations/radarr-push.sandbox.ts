import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";

import { catalogMessage } from "../../shared/messages.generated";
import { providerSettings, stringSetting } from "../integrations/provider-settings";
import { pushCollectionEntityToArr } from "../lib/integration-push";
import { kernelCollectionEventTarget, singleAttempt } from "./triggers";

export default defineAutomation({
	name: "radarr push",
	retry: singleAttempt,
	slug: "media.radarr-push",
	trigger: {
		executionScope: "user",
		targets: [kernelCollectionEventTarget("add-entity-to-collection")],
		inputProjection: {
			event: { compareProperties: [], properties: ["entitySchemaSlug", "entityId"] },
		},
	},
	run: ({ automation }, host) =>
		pushCollectionEntityToArr(host, automation, {
			label: "Radarr",
			resource: "movie",
			idField: "tmdbId",
			provider: "radarr",
			entitySchemaSlug: "movie",
			providerSlug: "movie.tmdb",
			addOptions: { searchForMovie: true },
		}),
	integrationProviders: [
		{
			slug: "radarr",
			name: catalogMessage("integration-provider.radarr.name"),
			description: catalogMessage("integration-provider.radarr.description"),
			settingsSchema: providerSettings("radarr", {
				baseUrl: stringSetting(catalogMessage("property.base-url"), "Radarr instance URL"),
				apiKey: stringSetting(catalogMessage("property.api-key"), "Radarr API key", true, true),
				profileId: stringSetting(
					catalogMessage("property.profile-id"),
					"Radarr quality profile ID",
				),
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
		},
	],
});
