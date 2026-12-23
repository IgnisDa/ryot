import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { CHANGE_SET_LIMITS, type SignalChange } from "@ryot-io/plugin-backend-sdk/core";
import { numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

import { mediaPositionUnits } from "../../shared/media-activity-profiles";
import { libraryTitleFolds } from "../lib/library-titles";
import { getSeasonContext, isSpecialSeason } from "./season-context";
import { consumedEntitySchemaSlugs } from "./triggers";

const parentMediaSlugs = new Set([
	"book",
	"show",
	"anime",
	"manga",
	"movie",
	"music",
	"video",
	"podcast",
	"audiobook",
	"comic-book",
	"video-game",
	"visual-novel",
]);

/** Episode properties a title's library summary reads; the kernel refolds a title whose own content changes. */
const summaryProperties = ["airingAt", "publishDate", "episodeNumber"];

/** The most signals one updated entity emits. */
const SIGNALS_PER_ENTITY = 3;

const isEpisode = (slug: string) => slug === "show-episode" || slug === "podcast-episode";

export default defineAutomation({
	slug: "media.entity-updated",
	name: "Media entity updated",
	trigger: {
		frequency: "batch",
		batchMaxItems: Math.floor(CHANGE_SET_LIMITS.signals / SIGNALS_PER_ENTITY),
		targets: consumedEntitySchemaSlugs.map((entitySchemaSlug) => ({
			entitySchemaSlug,
			resource: "entity" as const,
			operation: "update" as const,
			owner: { kind: "self" as const },
		})),
		inputProjection: {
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
	},
	run: ({ automation }, host) =>
		Effect.gen(function* () {
			const source = automation.payload;
			if (source.resource !== "entity" || source.operation !== "batch") {
				return {};
			}
			const updates = source.items.flatMap((item) => (item.operation === "update" ? [item] : []));
			const folds = yield* libraryTitleFolds(
				host,
				new Set(
					updates.flatMap((item) =>
						isEpisode(item.after.entitySchemaSlug) &&
						summaryProperties.some((name) => item.changedProperties.includes(name))
							? [item.population?.scopeEntity.id ?? item.after.id]
							: [],
					),
				),
			);
			const signals: Array<SignalChange> = [];
			for (const { after, before, population, changedProperties } of updates) {
				if (!population?.rootPreviouslyPopulated) {
					continue;
				}
				const scope = population.scopeEntity;
				const season = getSeasonContext(population.parentEntity);
				const emit = (
					schemaSlug: string,
					discriminator: string,
					properties: Record<string, JsonValue>,
				) => signals.push({ properties, schemaSlug, discriminator, subjectEntityId: scope.id });

				if (parentMediaSlugs.has(after.entitySchemaSlug)) {
					const oldStatus = stringValue(before.properties["productionStatus"]);
					const newStatus = stringValue(after.properties["productionStatus"]);
					if (oldStatus !== null && newStatus !== null && oldStatus !== newStatus) {
						emit("media.status.changed", `${after.id}:status`, {
							oldStatus,
							newStatus,
							entityName: scope.name,
							entitySchemaSlug: after.entitySchemaSlug,
						});
					}

					const oldYear = numberValue(before.properties["publishYear"]);
					const newYear = numberValue(after.properties["publishYear"]);
					if (
						oldYear !== null &&
						newYear !== null &&
						Number.isInteger(oldYear) &&
						Number.isInteger(newYear) &&
						oldYear !== newYear
					) {
						emit("media.release-date.changed", `${after.id}:publish-year`, {
							oldYear,
							newYear,
							entityName: scope.name,
							changeKind: "publish_year",
						});
					}
				}

				const entitySchemaSlug: string = after.entitySchemaSlug;
				const contentType = mediaPositionUnits(entitySchemaSlug)?.[0];
				if (contentType !== undefined) {
					const oldCount = numberValue(before.properties[contentType]);
					const newCount = numberValue(after.properties[contentType]);
					if (oldCount !== null && newCount !== null && oldCount !== newCount) {
						emit("media.content-count.changed", `${after.id}:content-count`, {
							oldCount,
							newCount,
							contentType,
							entityName: scope.name,
						});
					}
				}

				if (isEpisode(after.entitySchemaSlug) && !isSpecialSeason(season)) {
					const episodeNumber =
						numberValue(after.properties["episodeNumber"]) ??
						numberValue(before.properties["episodeNumber"]);
					if (episodeNumber !== null && Number.isInteger(episodeNumber)) {
						const seasonNumber = season?.seasonNumber;
						const episodeProperties = {
							episodeNumber,
							entityName: scope.name,
							...(seasonNumber === null || seasonNumber === undefined ? {} : { seasonNumber }),
						};
						if (before.name !== after.name) {
							emit("media.episode.name.changed", `${after.id}:name`, {
								...episodeProperties,
								newName: after.name,
								oldName: before.name,
							});
						}
						if (changedProperties.includes("primaryArtworkSourceId")) {
							emit("media.episode.images.changed", `${after.id}:images`, episodeProperties);
						}
						if (after.entitySchemaSlug === "show-episode") {
							const oldDate = stringValue(before.properties["publishDate"]);
							const newDate = stringValue(after.properties["publishDate"]);
							if (oldDate !== null && newDate !== null && oldDate !== newDate) {
								emit("media.release-date.changed", `${after.id}:episode-date`, {
									oldDate,
									newDate,
									...episodeProperties,
									changeKind: "episode_date",
								});
							}
						}
					}
				}
			}

			return { changes: { ...folds, ...(signals.length > 0 ? { signals } : {}) } };
		}),
});
