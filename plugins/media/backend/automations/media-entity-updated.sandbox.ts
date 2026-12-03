import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import type { SignalChange } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

import { isPositional } from "../../shared/media-schema-slugs";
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
	"podcast",
	"audiobook",
	"comic-book",
	"video-game",
	"visual-novel",
]);

/** Episode properties a title's library summary reads; the kernel refolds a title whose own content changes. */
const summaryProperties = ["airingAt", "publishDate", "episodeNumber"];

const stringValue = (value: JsonValue | undefined) => (typeof value === "string" ? value : null);
const numberValue = (value: JsonValue | undefined) =>
	typeof value === "number" && Number.isFinite(value) ? value : null;

export default defineAutomation({
	slug: "media.entity-updated",
	name: "Media entity updated",
	trigger: {
		targets: consumedEntitySchemaSlugs.map((entitySchemaSlug) => ({
			entitySchemaSlug,
			resource: "entity" as const,
			operation: "update" as const,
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
			if (source.resource !== "entity" || source.operation !== "update") {
				return {};
			}
			const episode =
				source.after.entitySchemaSlug === "show-episode" ||
				source.after.entitySchemaSlug === "podcast-episode";
			const folds =
				episode && summaryProperties.some((name) => source.changedProperties.includes(name))
					? yield* libraryTitleFolds(
							host,
							new Set([source.population?.scopeEntity.id ?? source.after.id]),
						)
					: {};
			if (!source.population?.rootPreviouslyPopulated) {
				return { changes: folds };
			}
			const population = source.population;

			const before = source.before;
			const after = source.after;
			const scope = population.scopeEntity;
			const season = getSeasonContext(population.parentEntity);
			const signals: Array<SignalChange> = [];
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
			if (isPositional(entitySchemaSlug)) {
				const contentType = entitySchemaSlug === "anime" ? "episodes" : "chapters";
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

			if (episode && !isSpecialSeason(season)) {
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
					if (source.changedProperties.includes("primaryArtworkSourceId")) {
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

			return { changes: { ...folds, ...(signals.length > 0 ? { signals } : {}) } };
		}),
});
