import type { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";

/** Characters in one text value of an activity detail, such as a source or platform. */
export const ACTIVITY_DETAIL_TEXT_LIMIT = 100;

export const CONSUMED_ON_SOURCES_LIMIT = 10;

/** Values a remembered list holds; logging adds new ones until it is full. */
export const REMEMBERED_LIST_LIMIT = 30;

export const consumedOnSettingKeys = {
	book: "consumedOnBook",
	show: "consumedOnShow",
	anime: "consumedOnAnime",
	movie: "consumedOnMovie",
	manga: "consumedOnManga",
	music: "consumedOnMusic",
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

/** The values in order, keeping the first of those equal ignoring case. */
export const uniqueIgnoringCase = (values: Iterable<string>) => {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const value of values) {
		const key = value.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			unique.push(value);
		}
	}
	return unique;
};

/** The list with each value it lacks ignoring case appended while it has room, or `undefined` when it gains none. */
export const rememberValues = (current: readonly string[], values: readonly string[]) => {
	const next = uniqueIgnoringCase([...current, ...values]).slice(
		0,
		Math.max(current.length, REMEMBERED_LIST_LIMIT),
	);
	return next.length === current.length ? undefined : next;
};

/** Suggestions from the user's remembered list, which may be unset or malformed, then history. */
export const rememberedSuggestions = (userList: unknown, ...history: (readonly string[])[]) =>
	uniqueIgnoringCase([
		...(Array.isArray(userList)
			? userList.filter((value): value is string => typeof value === "string")
			: []),
		...history.flat(),
	]);
