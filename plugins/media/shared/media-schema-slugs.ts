import { isEpisodicParent } from "./media-activity-profiles";

export const mediaLibraryMembership = {
	entryActions: [],
	librarySchemaSlug: "media-library",
	relationshipSlug: "in-media-library",
} as const;

const backlogEntryAction = {
	icon: "bookmark",
	eventSchemaSlug: "backlog",
	label: { key: "library.add-to-backlog" },
} as const;

const addEntryAction = {
	icon: "plus",
	eventSchemaSlug: null,
	label: { key: "library.add" },
} as const;

const finishEntryAction = {
	icon: "check",
	eventSchemaSlug: "complete",
	label: { key: "library.mark-finished" },
} as const;

const bulkAction = { operationSlug: "media-titles-bulk" } as const;

/** Shows and podcasts are finished episode by episode, so a search result only adds them. */
export const mediaTitleLibraryMembership = (entitySchemaSlug: string) => ({
	...mediaLibraryMembership,
	entryActions: [
		backlogEntryAction,
		isEpisodicParent(entitySchemaSlug) ? addEntryAction : finishEntryAction,
	],
	bulkActions: [
		...(isEpisodicParent(entitySchemaSlug)
			? []
			: [
					{
						...bulkAction,
						icon: "check",
						key: "complete",
						label: { key: "library.mark-finished" },
					},
				]),
		{ ...bulkAction, key: "backlog", icon: "bookmark", label: { key: "library.add-to-backlog" } },
		{
			...bulkAction,
			key: "remove",
			icon: "trash-2",
			label: { key: "library.bulk-remove" },
			warning: { key: "library.bulk-remove-warning" },
		},
	],
});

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
	"video",
] as const;

type BuiltinMediaEntitySchemaSlug = (typeof builtinMediaEntitySchemaSlugs)[number];

/**
 * Titles people follow: they wait for a release, return to an unfinished run and watch for provider
 * changes. A video is watched once it is out, so it stays out of release and unfinished-run reminders.
 */
export const followedMediaSchemaSlugs = builtinMediaEntitySchemaSlugs.filter(
	(slug): slug is Exclude<BuiltinMediaEntitySchemaSlug, "video"> => slug !== "video",
);

export const mediaMonitorableEntitySchemaSlugs = [
	"company",
	"person",
	...followedMediaSchemaSlugs,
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

export const followedFlatMediaSchemaSlugs = followedMediaSchemaSlugs.filter(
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
	"person" | "company" | MediaGroupSlug | BuiltinMediaEntitySchemaSlug;

export type MediaCreatorCreditSlug =
	BuiltinMediaEntitySchemaSlug | (typeof creatorGroupTargetSlugs)[number];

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
