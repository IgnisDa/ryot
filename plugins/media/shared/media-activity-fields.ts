import { reviewPropertyKeys } from "@ryot-io/plugin-kit/schema";

import { mediaActivityDetailKeys, mediaActivityDetailKeysFor } from "./activity-details";
import { isEpisodicParent, isPositional, mediaProgressUnits } from "./media-activity-profiles";
import { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";

export const mediaActivityEventSchemaSlugs = [
	"complete",
	"item-complete",
	"progress",
	"dropped",
	"on_hold",
	"backlog",
] as const;

export const mediaActivityEntitySchemaSlugs = [
	...builtinMediaEntitySchemaSlugs,
	"show-episode",
	"podcast-episode",
] as const;

const activityEntities = new Set<string>(mediaActivityEntitySchemaSlugs);
const episodeEntities = new Set(["show-episode", "podcast-episode"]);

const DATE_FIELDS = ["startedOn", "dateUnknown", "calendarDate"] as const;

/** Every property an activity edit can set or clear, for the absent-property precondition. */
export const mediaActivityPatchableKeys = [
	...DATE_FIELDS,
	...mediaActivityDetailKeys,
	"progressPercent",
	"consumptionBasis",
	"sourceRun",
	"sourceProgress",
	"position",
] as const;

const progressFields = (entitySchemaSlug: string): readonly string[] => [
	"progressPercent",
	...(mediaProgressUnits(entitySchemaSlug) === undefined ? [] : ["position"]),
];

/** The properties the manifest declares for an activity event, or `undefined` when it has none. */
export const mediaActivityDeclaredProperties = (
	entitySchemaSlug: string,
	eventSchemaSlug: string,
): undefined | readonly string[] => {
	if (!activityEntities.has(entitySchemaSlug)) {
		return undefined;
	}
	const episode = episodeEntities.has(entitySchemaSlug);
	const parent = isEpisodicParent(entitySchemaSlug);
	const details = mediaActivityDetailKeysFor(entitySchemaSlug, eventSchemaSlug);
	switch (eventSchemaSlug) {
		case "dropped":
		case "on_hold":
			if (episode) {
				return undefined;
			}
			return [
				...DATE_FIELDS,
				"consumptionBasis",
				"sourceRun",
				"sourceProgress",
				...details,
				...(parent ? [] : progressFields(entitySchemaSlug)),
			];
		case "backlog":
			return episode ? undefined : [];
		case "complete":
			return [
				"integrationSourceKey",
				"sourceProgress",
				"sourceRun",
				"consumptionBasis",
				"calendarDate",
				...details,
				"startedOn",
				"dateUnknown",
				"completionKey",
				"completionSilent",
			];
		case "progress":
			return parent
				? undefined
				: [
						"integrationSourceKey",
						...progressFields(entitySchemaSlug),
						...DATE_FIELDS,
						...details,
						"consumptionBasis",
						"sourceRun",
						"sourceProgress",
					];
		case "item-complete":
			return isPositional(entitySchemaSlug)
				? [
						...DATE_FIELDS,
						...details,
						"position",
						"consumptionBasis",
						"sourceRun",
						"sourceProgress",
					]
				: undefined;
		default:
			return undefined;
	}
};

/**
 * Progress is a cumulative position on positional media. Everywhere else it is a percent, or a
 * position in the title's own unit when it has one.
 */
export const mediaProgressRuleError = (
	entitySchemaSlug: string,
	progress: { readonly percent: boolean; readonly position: boolean },
	requirePosition: boolean,
) => {
	const positional = isPositional(entitySchemaSlug);
	if (progress.position && mediaProgressUnits(entitySchemaSlug) === undefined) {
		return catalogMessage("rejection.progress.percent-only");
	}
	if (positional && (progress.percent || (requirePosition && !progress.position))) {
		return catalogMessage("rejection.progress.position-only");
	}
	return undefined;
};

/** The declared properties an activity edit may change on this event. */
export const mediaActivityPatchableProperties = (
	entitySchemaSlug: string,
	eventSchemaSlug: string,
): readonly string[] => {
	const positional = isPositional(entitySchemaSlug);
	return (mediaActivityDeclaredProperties(entitySchemaSlug, eventSchemaSlug) ?? []).filter(
		(key) =>
			key === "position" ||
			(key === "progressPercent" && !positional) ||
			[...DATE_FIELDS, ...mediaActivityDetailKeys].some((field) => field === key),
	);
};

export const mediaReviewDeclaredProperties = (entitySchemaSlug: string): readonly string[] =>
	isPositional(entitySchemaSlug)
		? [...reviewPropertyKeys, "consumptionEventId", "position"]
		: [...reviewPropertyKeys, "consumptionEventId"];
