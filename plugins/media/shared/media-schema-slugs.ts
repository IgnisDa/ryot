import { isEpisodicParent } from "./media-activity-profiles";

export const mediaLibraryMembership = {
	entryEvent: null,
	librarySchemaSlug: "media-library",
	relationshipSlug: "in-media-library",
} as const;

export const mediaBacklogLibraryMembership = {
	...mediaLibraryMembership,
	entryEvent: { eventSchemaSlug: "backlog", label: { key: "library.add-to-backlog" } },
} as const;

export const builtinMediaEntitySchemaSlugs = [
	"book",
	"comic-book",
	"anime",
	"movie",
	"show",
	"manga",
	"audiobook",
	"podcast",
	"video-game",
	"music",
	"visual-novel",
] as const;

export const mediaMonitorableEntitySchemaSlugs = [
	"company",
	"person",
	...builtinMediaEntitySchemaSlugs,
] as const;

export const isMediaMonitorable = (entitySchemaSlug: string) =>
	mediaMonitorableEntitySchemaSlugs.some((slug) => slug === entitySchemaSlug);

export const mediaOwnableEntitySchemaSlugs = [
	...builtinMediaEntitySchemaSlugs,
	"show-episode",
	"podcast-episode",
] as const;

export const flatMediaSchemaSlugs = builtinMediaEntitySchemaSlugs.filter(
	(slug) => !isEpisodicParent(slug),
);

export const mediaGroupMemberSlugs = {
	"book-group": "book",
	"movie-group": "movie",
	"music-group": "music",
	"audiobook-group": "audiobook",
	"comic-book-group": "comic-book",
	"video-game-group": "video-game",
} as const;

export type MediaGroupSlug = keyof typeof mediaGroupMemberSlugs;

export const mediaGroupSlugs = [
	"movie-group",
	"audiobook-group",
	"book-group",
	"comic-book-group",
	"music-group",
	"video-game-group",
] as const satisfies readonly MediaGroupSlug[];

export const creatorGroupTargetSlugs = [
	"music-group",
	"video-game-group",
] as const satisfies readonly MediaGroupSlug[];

export type MediaArtworkSchemaSlug =
	MediaGroupSlug | (typeof builtinMediaEntitySchemaSlugs)[number];

export type MediaCreatorCreditSlug =
	(typeof creatorGroupTargetSlugs)[number] | (typeof builtinMediaEntitySchemaSlugs)[number];

export const mediaLibraryMemberEntitySchemaSlugs = [
	"person",
	"company",
	...mediaGroupSlugs,
	...builtinMediaEntitySchemaSlugs,
	"show-season",
	"show-episode",
	"podcast-episode",
] as const;

export const mediaFoldEventSchemaSlugs = [
	"progress",
	"complete",
	"item-complete",
	"dropped",
	"on_hold",
	"backlog",
	"list-state",
	"review",
] as const;

const self = { kind: "self" } as const;

export const mediaFoldEvents = mediaFoldEventSchemaSlugs.map((eventSchemaSlug) => ({
	owner: self,
	eventSchemaSlug,
}));

/** The fold every library member schema declares, over the Media history event schemas. */
export const mediaFolds = mediaLibraryMemberEntitySchemaSlugs.map((entitySchemaSlug) => ({
	events: mediaFoldEvents,
	subject: { owner: self, entitySchemaSlug },
}));

export const mediaLibraryEligibleEntitySchemaSlugs = [
	"media-library",
	...mediaLibraryMemberEntitySchemaSlugs,
] as const;
