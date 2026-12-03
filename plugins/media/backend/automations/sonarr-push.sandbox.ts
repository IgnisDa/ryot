import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";

import { sonarrIntegrationProvider } from "../integrations/push-providers";
import { pushCollectionEntityToArr } from "../lib/integration-push";
import { kernelCollectionEventTarget, singleAttempt } from "./triggers";

export default defineAutomation({
	name: "sonarr push",
	retry: singleAttempt,
	slug: "media.sonarr-push",
	integrationProviders: [sonarrIntegrationProvider],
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
});
