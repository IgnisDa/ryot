import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import {
	builtinMediaEntitySchemaSlugs,
	creatorGroupTargetSlugs,
	mediaGroupMemberSlugs,
	mediaGroupSlugs,
} from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";

const outgoing = (slug: string) => ({ slug, direction: "outgoing" as const });

const writtenKinds = new Set(["book", "manga", "audiobook", "comic-book"]);
const musicKinds = new Set(["music", "music-group"]);

const peopleLinks = (target: string) => {
	if (writtenKinds.has(target)) {
		return { leading: true, name: catalogMessage("editor.credits.authors") };
	}
	return musicKinds.has(target)
		? { leading: true, name: catalogMessage("editor.credits.artists") }
		: { name: catalogMessage("editor.credits.people") };
};

const credits = (target: string): MediaEditorRelationships => [
	{ direction: "incoming", slug: `person-to-${target}`, ...peopleLinks(target) },
	{
		direction: "incoming",
		slug: `company-to-${target}`,
		name: writtenKinds.has(target)
			? catalogMessage("editor.credits.publishers")
			: catalogMessage("editor.credits.companies"),
	},
];

const mediaChildEntityParents = {
	"show-season": { parentSchemaSlug: "show", relationshipSlug: "show-to-show-season" },
	"podcast-episode": {
		parentSchemaSlug: "podcast",
		relationshipSlug: "podcast-to-podcast-episode",
	},
	"show-episode": {
		parentSchemaSlug: "show-season",
		relationshipSlug: "show-season-to-show-episode",
	},
} as const;

/** The links that hold a title's seasons and episodes. */
export const mediaContainmentSlugs = Object.values(mediaChildEntityParents).map(
	({ relationshipSlug }) => relationshipSlug,
);

export type MediaChildEntitySchemaSlug = keyof typeof mediaChildEntityParents;

export const isMediaChildEntitySchemaSlug = (slug: string): slug is MediaChildEntitySchemaSlug =>
	Object.hasOwn(mediaChildEntityParents, slug);

type MediaEntityEditor = {
	readonly deletable?: boolean;
	readonly createTitle: LocalMessage;
	readonly relationships: MediaEditorRelationships;
};

type MediaEditorRelationships = ReadonlyArray<{
	readonly slug: string;
	readonly leading?: boolean;
	readonly name?: LocalMessage;
	readonly direction: "parent" | "outgoing" | "incoming";
}>;

const editorRelationships: Readonly<Record<string, Omit<MediaEntityEditor, "createTitle">>> = {
	...Object.fromEntries(
		builtinMediaEntitySchemaSlugs.map((slug) => [
			slug,
			{ relationships: [outgoing(`${slug}-to-genre`), ...credits(slug)] },
		]),
	),
	"video-game": {
		relationships: [
			outgoing("video-game-to-video-game"),
			outgoing("video-game-to-genre"),
			...credits("video-game"),
		],
	},
	...Object.fromEntries(
		mediaGroupSlugs.map((group) => [
			group,
			{
				relationships: [
					outgoing(`${group}-to-${mediaGroupMemberSlugs[group]}`),
					...(creatorGroupTargetSlugs.some((slug) => slug === group) ? credits(group) : []),
				],
			},
		]),
	),
	...Object.fromEntries(
		Object.entries(mediaChildEntityParents).map(([slug, { relationshipSlug }]) => [
			slug,
			{
				deletable: true,
				relationships: [{ slug: relationshipSlug, direction: "parent" as const }],
			},
		]),
	),
	genre: { relationships: [] },
	person: { relationships: [] },
	company: { relationships: [] },
};

const createTitles = {
	book: catalogMessage("editor.create.book"),
	show: catalogMessage("editor.create.show"),
	anime: catalogMessage("editor.create.anime"),
	genre: catalogMessage("editor.create.genre"),
	manga: catalogMessage("editor.create.manga"),
	movie: catalogMessage("editor.create.movie"),
	music: catalogMessage("editor.create.music"),
	video: catalogMessage("editor.create.video"),
	person: catalogMessage("editor.create.person"),
	company: catalogMessage("editor.create.company"),
	podcast: catalogMessage("editor.create.podcast"),
	audiobook: catalogMessage("editor.create.audiobook"),
	"book-group": catalogMessage("editor.create.series"),
	"music-group": catalogMessage("editor.create.album"),
	"movie-group": catalogMessage("editor.create.series"),
	"show-season": catalogMessage("editor.create.season"),
	"show-episode": catalogMessage("editor.create.episode"),
	"comic-book": catalogMessage("editor.create.comic-book"),
	"video-game": catalogMessage("editor.create.video-game"),
	"audiobook-group": catalogMessage("editor.create.series"),
	"comic-book-group": catalogMessage("editor.create.series"),
	"podcast-episode": catalogMessage("editor.create.episode"),
	"visual-novel": catalogMessage("editor.create.visual-novel"),
	"video-game-group": catalogMessage("editor.create.franchise"),
} satisfies Record<string, LocalMessage>;

export const mediaEntityEditors: Readonly<Record<string, MediaEntityEditor>> = Object.fromEntries(
	Object.entries(createTitles).flatMap(([slug, createTitle]) => {
		const editor = editorRelationships[slug];
		return editor === undefined ? [] : [[slug, { createTitle, ...editor }]];
	}),
);

export const mediaEntityCreateRoute = (entitySchemaSlug: string) => `/${entitySchemaSlug}/new`;

export const mediaEntityEditRoute = (entitySchemaSlug: string, entityId: string) =>
	`/${entitySchemaSlug}/${encodeURIComponent(entityId)}/edit`;

const childNumberProperties = ["seasonNumber", "episodeNumber"] as const;

export const mediaChildCreateSearch = (
	parentEntityId: string,
	initialProperties: Readonly<Record<string, number>>,
): Readonly<Record<string, string>> => ({
	parent: parentEntityId,
	...Object.fromEntries(
		childNumberProperties.flatMap((key) =>
			initialProperties[key] === undefined ? [] : [[key, String(initialProperties[key])]],
		),
	),
});

export const mediaChildCreateInput = (
	entitySchemaSlug: string,
	search: { readonly get: (key: string) => null | string },
) => {
	const parent = search.get("parent");
	if (!isMediaChildEntitySchemaSlug(entitySchemaSlug) || parent === null) {
		return {};
	}
	return {
		parents: { [mediaChildEntityParents[entitySchemaSlug].relationshipSlug]: parent },
		initialProperties: Object.fromEntries(
			childNumberProperties.flatMap((key) => {
				const value = Number(search.get(key) ?? Number.NaN);
				return Number.isInteger(value) && value >= 0 ? [[key, value]] : [];
			}),
		),
	};
};

const editorRoutes: Record<
	string,
	{ readonly kind: "edit" | "create"; readonly entitySchemaSlug: string }
> = {};
for (const entitySchemaSlug of Object.keys(mediaEntityEditors)) {
	editorRoutes[mediaEntityCreateRoute(entitySchemaSlug)] = { kind: "create", entitySchemaSlug };
	editorRoutes[`/${entitySchemaSlug}/$entityId/edit`] = { kind: "edit", entitySchemaSlug };
}

export const mediaEntityEditorRoutes: Readonly<typeof editorRoutes> = editorRoutes;
