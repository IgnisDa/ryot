import { rememberedSuggestions, uniqueIgnoringCase } from "@ryot-io/plugin-kit/schema";

import type { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";

export const consumedOnSettingKeys = {
	book: "consumedOnBook",
	show: "consumedOnShow",
	anime: "consumedOnAnime",
	movie: "consumedOnMovie",
	manga: "consumedOnManga",
	music: "consumedOnMusic",
	video: "consumedOnVideo",
	podcast: "consumedOnPodcast",
	audiobook: "consumedOnAudiobook",
	"video-game": "consumedOnVideoGame",
	"comic-book": "consumedOnComicBook",
	"visual-novel": "consumedOnVisualNovel",
} as const satisfies Record<(typeof builtinMediaEntitySchemaSlugs)[number], string>;

export const platformSettingKeys = {
	"video-game": "platformsVideoGame",
} as const satisfies Partial<Record<(typeof builtinMediaEntitySchemaSlugs)[number], string>>;

/** The user setting that remembers each activity detail's values, per media type. */
const rememberedListSettingKeys = {
	platform: platformSettingKeys,
	consumedOn: consumedOnSettingKeys,
} as const;

export type RememberedDetail = keyof typeof rememberedListSettingKeys;

export const rememberedDetails = [
	"consumedOn",
	"platform",
] as const satisfies readonly RememberedDetail[];

export const rememberedListSettingKey = (detail: RememberedDetail, schemaSlug: string) =>
	Object.entries(rememberedListSettingKeys[detail]).find(([slug]) => slug === schemaSlug)?.[1];

/** Values offered for a remembered detail: catalog values first, then the user's list, then history. */
export const rememberedDetailSuggestions = (input: {
	readonly remembered: unknown;
	readonly history: readonly string[];
	readonly catalog?: readonly string[];
}) =>
	uniqueIgnoringCase([
		...(input.catalog ?? []),
		...rememberedSuggestions(input.remembered, input.history),
	]);
