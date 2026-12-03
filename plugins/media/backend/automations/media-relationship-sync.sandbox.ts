import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { FOLD_LIMITS } from "@ryot-app/plugin-backend-sdk/folds";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

import { libraryTitleFolds } from "../lib/library-titles";
import { getSeasonContext, isSpecialSeason } from "./season-context";
import { relationshipTargets } from "./triggers";

export default defineAutomation({
	slug: "media.relationship-sync",
	name: "Media relationship sync",
	trigger: {
		frequency: "batch",
		batchMaxItems: FOLD_LIMITS.requestEntities,
		targets: relationshipTargets([
			"show-to-show-season",
			"show-season-to-show-episode",
			"podcast-to-podcast-episode",
		]),
		inputProjection: {
			relationship: {
				properties: [],
				compareProperties: [],
				parentEntityProperties: ["seasonNumber"],
			},
		},
	},
	run: ({ automation }, host) =>
		Effect.gen(function* () {
			const source = automation.payload;
			if (source.resource !== "relationship" || source.operation !== "batch") {
				return {};
			}
			const folds = yield* libraryTitleFolds(
				host,
				new Set(
					source.items.flatMap((item) =>
						item.operation === "update"
							? []
							: [
									item.population?.scopeEntity.id ??
										(item.operation === "delete" ? item.before : item.after).sourceEntityId,
								],
					),
				),
			);
			// The leader carries the group's counts, and only one chunk of a split batch holds it.
			const leader = source.items.find((item) => item.population?.batch?.isLeader === true);
			const population = leader?.population;
			const batch = population?.batch;
			if (!leader || !population?.rootPreviouslyPopulated || !batch) {
				return { changes: folds };
			}
			const snapshot = leader.operation === "delete" ? leader.before : leader.after;
			const season = getSeasonContext(population.parentEntity);

			const properties: Record<string, JsonValue> = {
				newCount: batch.afterCount,
				oldCount: batch.beforeCount,
				entityName: population.scopeEntity.name,
			};
			if (
				snapshot.relationshipSchemaSlug === "show-to-show-season" &&
				batch.beforeCount !== batch.afterCount
			) {
				return {
					changes: {
						...folds,
						signals: [
							{
								properties,
								discriminator: batch.id,
								schemaSlug: "media.season-count.changed",
								subjectEntityId: population.scopeEntity.id,
							},
						],
					},
				};
			}
			if (
				(snapshot.relationshipSchemaSlug === "show-season-to-show-episode" ||
					snapshot.relationshipSchemaSlug === "podcast-to-podcast-episode") &&
				batch.createdCount > 0 &&
				!isSpecialSeason(season)
			) {
				const seasonNumber = season?.seasonNumber;
				return {
					changes: {
						...folds,
						signals: [
							{
								discriminator: batch.id,
								schemaSlug: "media.episode.discovered",
								subjectEntityId: population.scopeEntity.id,
								properties: {
									...properties,
									discoveredCount: batch.createdCount,
									...(seasonNumber === null || seasonNumber === undefined ? {} : { seasonNumber }),
								},
							},
						],
					},
				};
			}
			return { changes: folds };
		}),
});
