import { expect, it } from "bun:test";

import customPublishYearDefinition from "./custom-publish-year-policy.sandbox";
import episodicPolicyDefinition from "./episodic-session-policy.sandbox";
import jellyfinDefinition from "./jellyfin-push.sandbox";
import associationDefinition from "./media-association.sandbox";
import entityUpdatedDefinition from "./media-entity-updated.sandbox";
import relationshipSyncDefinition from "./media-relationship-sync.sandbox";
import notificationDefinition from "./notification.sandbox";
import radarrDefinition from "./radarr-push.sandbox";
import reviewCreatedDefinition from "./review-created.sandbox";
import sonarrDefinition from "./sonarr-push.sandbox";

const customPublishYear = customPublishYearDefinition.manifest;
const episodicPolicy = episodicPolicyDefinition.manifest;
const jellyfin = jellyfinDefinition.manifest;
const association = associationDefinition.manifest;
const entityUpdated = entityUpdatedDefinition.manifest;
const relationshipSync = relationshipSyncDefinition.manifest;
const notification = notificationDefinition.manifest;
const radarr = radarrDefinition.manifest;
const reviewCreated = reviewCreatedDefinition.manifest;
const sonarr = sonarrDefinition.manifest;

it("declares the media automation input projections", () => {
	expect({
		[radarr.slug]: radarr.inputProjection,
		[sonarr.slug]: sonarr.inputProjection,
		[jellyfin.slug]: jellyfin.inputProjection,
		[association.slug]: association.inputProjection,
		[notification.slug]: notification.inputProjection,
		[reviewCreated.slug]: reviewCreated.inputProjection,
		[entityUpdated.slug]: entityUpdated.inputProjection,
		[episodicPolicy.slug]: episodicPolicy.inputProjection,
		[relationshipSync.slug]: relationshipSync.inputProjection,
		[customPublishYear.slug]: customPublishYear.inputProjection,
	}).toEqual({
		"media.episodic-session": { event: { properties: [] } },
		"media.review-created": { event: { properties: [], compareProperties: [] } },
		"media.custom-publish-year": { entity: { properties: ["publishDate", "publishYear"] } },
		"media.jellyfin-push": { event: { compareProperties: [], properties: ["completionSilent"] } },
		"media.sonarr-push": {
			event: { compareProperties: [], properties: ["entitySchemaSlug", "entityId"] },
		},
		"media.radarr-push": {
			event: { compareProperties: [], properties: ["entitySchemaSlug", "entityId"] },
		},
		"media.association": {
			relationship: {
				compareProperties: [],
				parentEntityProperties: [],
				properties: ["roles", "roleCodes"],
			},
		},
		"media.relationship-sync": {
			relationship: {
				properties: [],
				compareProperties: [],
				parentEntityProperties: ["seasonNumber"],
			},
		},
		"media.notification": {
			signal: {
				properties: [
					"entityName",
					"subjectName",
					"associations",
					"oldStatus",
					"newStatus",
					"contentType",
					"oldCount",
					"newCount",
					"seasonNumber",
					"discoveredCount",
					"changeKind",
					"oldYear",
					"newYear",
					"episodeNumber",
					"oldDate",
					"newDate",
					"oldName",
					"newName",
					"days",
					"lifecycleState",
				],
			},
		},
		"media.entity-updated": {
			entity: {
				parentEntityProperties: ["seasonNumber"],
				properties: [
					"productionStatus",
					"publishYear",
					"episodes",
					"chapters",
					"episodeNumber",
					"publishDate",
				],
				compareProperties: [
					{ equality: "json", property: "primaryArtworkSourceId" },
					{ equality: "json", property: "airingAt" },
					{ equality: "json", property: "publishDate" },
					{ equality: "json", property: "episodeNumber" },
				],
			},
		},
	});
});
