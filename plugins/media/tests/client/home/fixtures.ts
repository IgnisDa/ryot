import { Result } from "@ryot-io/plugin-kit/effect";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import type { PropertySchema } from "@ryot-io/plugin-kit/schema";

import type { MediaPosition } from "../../../shared/consumption";
import { rowsResult } from "../query-result-fixture";

export const includeResult = (items: readonly unknown[]) => ({
	items,
	pageInfo: { hasMore: false, limit: items.length },
});

export const rows = (items: readonly unknown[]) =>
	rowsResult(items, { limit: 20, hasMore: false, nextCursor: null });

export const mediaIdentity = (id: string, name: string, schemaSlug: string) => ({
	id,
	name,
	schemaSlug,
	restriction: null,
	translationStatus: { state: "idle", availability: "none" },
	image: { type: "remote", url: `https://images.test/${id}.jpg` },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
});

export const flatRow = (
	id: string,
	name: string,
	schemaSlug: string,
	fields: {
		readonly pages?: number;
		readonly positionTotal?: number;
		readonly position?: MediaPosition;
		readonly latestActivityAt: string;
		readonly progressPercent?: number;
	},
) => ({
	...mediaIdentity(id, name, schemaSlug),
	volumes: null,
	runtime: null,
	episodes: null,
	chapters: null,
	state: "in_progress",
	pages: fields.pages ?? null,
	position: fields.position ?? null,
	latestActivityAt: fields.latestActivityAt,
	positionTotal: fields.positionTotal ?? null,
	progressPercent: fields.progressPercent ?? null,
});

export const nextUpRow = (seasonNumber: null | number, episodeNumber: number, name: string) => ({
	assetStatus: { state: "idle", availability: "none" },
	...mediaIdentity(`episode-${episodeNumber}`, name, "show-episode"),
	name,
	seasonNumber,
	runtime: null,
	episodeNumber,
	position: null,
	airingAt: null,
	description: null,
	publishDate: null,
	state: "untracked",
	progressPercent: null,
	airingSourceUrl: null,
});

export const episodicRow = (
	id: string,
	name: string,
	schemaSlug: "show" | "podcast",
	latestActivityAt: string,
	nextUp: null | ReturnType<typeof nextUpRow>,
) => ({
	...mediaIdentity(id, name, schemaSlug),
	latestActivityAt,
	airedEpisodes: 4,
	watchedEpisodes: 1,
	state: "in_progress",
	nextUp: includeResult(nextUp === null ? [] : [nextUp]),
});

export const decodeRecipe = <Success>(
	recipe: { decode: Recipe<Success, PropertySchema>["decode"] },
	data: Readonly<Record<string, unknown>>,
) => Result.getOrThrow(recipe.decode({ data }));
