import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";

/** The create of `eventSchemaSlug` events on `entitySchemaSlug`, from a `entity:event` slug pair. */
export const eventTarget = (qualifiedSlug: string) => {
	const separator = qualifiedSlug.indexOf(":");
	return {
		resource: "event" as const,
		operation: "create" as const,
		entitySchemaSlug: qualifiedSlug.slice(0, separator),
		eventSchemaSlug: qualifiedSlug.slice(separator + 1),
	};
};

/** The create of a kernel collection event, such as a review or an entity added to a collection. */
export const kernelCollectionEventTarget = (
	eventSchemaSlug: "review" | "add-entity-to-collection" | "remove-entity-from-collection",
) => ({
	eventSchemaSlug,
	resource: "event" as const,
	operation: "create" as const,
	owner: { kind: "kernel" as const },
	entitySchemaSlug: "collection" as const,
});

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
];

/** Relationship schemas that credit a person or company on a media item or group. */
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
