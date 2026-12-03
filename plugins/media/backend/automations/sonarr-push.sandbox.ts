import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import type { IntegrationRecord } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { sonarrIntegrationProvider } from "../integrations/providers";
import { fetchEntity } from "../lib/host-reads";
import {
	collectionSyncMatches,
	type IntegrationPushHost,
	integrationsDisabledForUser,
	listActiveIntegrations,
	logPushFailure,
	normalizeBaseUrl,
	resolveEntityProviderSlug,
} from "../lib/integration-push";
import { kernelCollectionEventTarget, singleAttempt } from "./triggers";

const pushShowToSonarr = (
	host: IntegrationPushHost,
	integration: IntegrationRecord,
	tvdbId: string,
) => {
	const specifics = asRecord(integration.providerSpecifics);
	const baseUrl = normalizeBaseUrl(specifics?.["baseUrl"]);
	const apiKey = specifics?.["apiKey"];
	if (!specifics || !baseUrl || typeof apiKey !== "string") {
		return Effect.void;
	}

	const requestBody = {
		monitored: true,
		tvdbId: Number(tvdbId),
		tags: asArray(specifics["tagIds"]),
		rootFolderPath: specifics["rootFolderPath"],
		addOptions: { searchForMissingEpisodes: true },
		qualityProfileId: Number(specifics["profileId"]),
	};

	return host
		.httpCall("POST", `${baseUrl}/api/v3/series`, {
			body: JSON.stringify(requestBody),
			headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
		})
		.pipe(
			Effect.asVoid,
			Effect.catch((error) => logPushFailure(host, "Sonarr", error)),
		);
};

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
	run: ({ automation }, host) => {
		const payload = automation.payload;
		if (
			payload.category !== "change" ||
			payload.resource !== "event" ||
			payload.operation !== "create"
		) {
			return Effect.succeed({});
		}

		return Effect.gen(function* () {
			const event = payload.after;
			if (
				event.entitySchemaPluginId !== null ||
				event.eventSchemaPluginId !== null ||
				event.entitySchemaSlug !== "collection" ||
				event.eventSchemaSlug !== "add-entity-to-collection"
			) {
				return {};
			}
			const entitySchemaSlug = event.properties["entitySchemaSlug"];
			const entityId = event.properties["entityId"];
			if (entitySchemaSlug !== "show" || typeof entityId !== "string") {
				return {};
			}
			const [disabled, integrations] = yield* Effect.all(
				[integrationsDisabledForUser(host), listActiveIntegrations(host, "sonarr")],
				{ concurrency: "unbounded" },
			);
			if (disabled) {
				return {};
			}
			const matching = integrations.filter((integration) =>
				collectionSyncMatches(integration, event.entityId),
			);
			if (matching.length === 0) {
				return {};
			}
			const entity = yield* fetchEntity(host, entityId);
			const providerSlug = yield* resolveEntityProviderSlug(host, entity);
			const externalId = entity.externalId;
			if (providerSlug !== "show.tvdb" || !externalId) {
				return {};
			}
			yield* Effect.forEach(
				matching,
				(integration) => pushShowToSonarr(host, integration, externalId),
				{ discard: true, concurrency: 1 },
			);
			return {};
		});
	},
});
