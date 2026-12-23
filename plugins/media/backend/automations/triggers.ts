import type { AutomationTrigger } from "@ryot-io/plugin-backend-sdk/automation";

import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";

export const eventTarget = (
	qualifiedSlug: string,
	owner: AutomationTrigger["targets"][number]["owner"] = { kind: "self" },
) => {
	const separator = qualifiedSlug.indexOf(":");
	return {
		owner,
		resource: "event" as const,
		operation: "create" as const,
		entitySchemaSlug: qualifiedSlug.slice(0, separator),
		eventSchemaSlug: qualifiedSlug.slice(separator + 1),
	};
};

/** Media entity schemas that consumption events are logged on, with their episodes. */
export const consumedEntitySchemaSlugs = [
	...builtinMediaEntitySchemaSlugs,
	"show-episode",
	"podcast-episode",
];

/** Entity schemas with a `complete` event. */
export const completableEntitySchemaSlugs = [
	"book",
	"comic-book",
	"anime",
	"movie",
	"show",
	"show-episode",
	"manga",
	"audiobook",
	"podcast",
	"podcast-episode",
	"video-game",
	"music",
	"visual-novel",
	"video",
];

/** Entity schemas with a `review` event. */
export const reviewableEntitySchemaSlugs = [
	"person",
	"company",
	"movie-group",
	"audiobook-group",
	"book-group",
	"comic-book-group",
	"music-group",
	"video-game-group",
	"book",
	"comic-book",
	"anime",
	"movie",
	"show",
	"show-season",
	"show-episode",
	"manga",
	"audiobook",
	"podcast",
	"podcast-episode",
	"video-game",
	"music",
	"visual-novel",
	"video",
];

/**
 * Relationship schemas whose credits are announced to people monitoring the person or company. New
 * videos have their own notification.
 */
export const creditRelationshipSchemaSlugs = (["company", "person"] as const).flatMap((creator) =>
	[
		"anime",
		"audiobook",
		"book",
		"comic-book",
		"manga",
		"movie",
		"music",
		"music-group",
		"podcast",
		"show",
		"video-game",
		"video-game-group",
		"visual-novel",
	].map((media) => `${creator}-to-${media}`),
);

/** Every create, update and delete of each relationship schema in `slugs`. */
export const relationshipTargets = (slugs: ReadonlyArray<string>) =>
	slugs.flatMap((relationshipSchemaSlug) =>
		(["create", "update", "delete"] as const).map((operation) => ({
			operation,
			relationshipSchemaSlug,
			owner: { kind: "self" as const },
			resource: "relationship" as const,
		})),
	);

/** The retry policy of hooks that push to an external system: one attempt. */
export const singleAttempt = {
	maxAttempts: 1,
	maxDelayMs: 60_000,
	initialDelayMs: 1_000,
	externalIdempotency: "none",
} as const;
