import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";

import { radarrIntegrationProvider } from "../integrations/push-providers";
import { pushCollectionEntityToArr } from "../lib/integration-push";
import { kernelCollectionEventTarget, singleAttempt } from "./triggers";

export default defineAutomation({
	name: "radarr push",
	retry: singleAttempt,
	slug: "media.radarr-push",
	integrationProviders: [radarrIntegrationProvider],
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
});
