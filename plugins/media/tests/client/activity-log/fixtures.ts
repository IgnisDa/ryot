import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";

import { holdsLiteral, readsTableAlias, rowsPagination } from "../../ryotql-test-utils";
import { episodicEpisode } from "../episodic/episodes-fixture";
import { rowsResult } from "../query-result-fixture";

type Row = Record<string, unknown>;

type Pages = readonly (readonly Row[])[];

const includeRows = (items: readonly Row[]) => ({
	items,
	pageInfo: { limit: 100, hasMore: false },
});

const aggregateRows = (values: readonly string[]) => ({
	type: "aggregate" as const,
	pageInfo: { limit: 10, hasMore: false, nextCursor: null },
	items: values.map((value) => ({ value, lastUsedAt: "2026-03-01T00:00:00.000Z" })),
});

export const contextTarget = (overrides: Row = {}) => ({
	pages: null,
	name: "Heat",
	runtime: null,
	volumes: null,
	id: "entity-1",
	chapters: null,
	episodes: null,
	position: null,
	timeSpent: null,
	restriction: null,
	state: "untracked",
	schemaSlug: "movie",
	positionTotal: null,
	progressPercent: null,
	latestActivityAt: null,
	platformReleases: null,
	seasons: includeRows([]),
	showNextUp: includeRows([]),
	podcastNextUp: includeRows([]),
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	...overrides,
});

/** An episode nobody has started, as far as its position goes. */
export const unplayed = { runtime: 48, position: null, progressPercent: null };

export const seasonRow = (seasonNumber: number) => ({
	seasonNumber,
	id: `season-${seasonNumber}`,
	name: `Season ${seasonNumber}`,
});

export const choiceRow = (seasonNumber: number, episodeNumber: number, state = "untracked") => ({
	state,
	runtime: 48,
	episodeNumber,
	position: null,
	progressPercent: null,
	publishDate: "2025-01-01",
	id: `s${seasonNumber}e${episodeNumber}`,
	name: `Episode ${episodeNumber} of ${seasonNumber}`,
});

export const earlierRow = (seasonNumber: null | number, episodeNumber: number) => ({
	seasonNumber,
	episodeNumber,
	name: `Earlier ${episodeNumber}`,
	id: seasonNumber === null ? `p${episodeNumber}` : `s${seasonNumber}e${episodeNumber}`,
});

export const podcastRow = (episodeNumber: number, state = "untracked") =>
	episodicEpisode({
		state,
		episodeNumber,
		id: `p${episodeNumber}`,
		name: `Podcast ${episodeNumber}`,
	});

export type ActivityLogFake = {
	readonly podcast?: Pages;
	readonly seasonChoices?: Pages;
	readonly episodeSeason?: number;
	readonly target?: Row | undefined;
	readonly recent?: readonly string[];
	readonly platforms?: readonly string[];
	readonly consumedOn?: readonly string[];
	readonly earlier?: Readonly<Record<string, Pages>>;
	readonly seasons?: Readonly<Record<number, Pages>>;
	readonly reviewLinks?: { readonly reviews: readonly Row[]; readonly occurrences: readonly Row[] };
};

const pagedRows = (pages: Pages, after: string | undefined) => {
	const index = after === undefined ? 0 : Number(after.replace("page-", ""));
	const hasMore = index < pages.length - 1;
	return rowsResult(pages[index] ?? [], {
		hasMore,
		limit: 100,
		nextCursor: hasMore ? `page-${index + 1}` : null,
	});
};

export const activityLogQuery =
	(fake: ActivityLogFake, requests: string[] = []) =>
	(request: PluginExecutionRequest) => {
		const document = bindTestRequest(request);
		const reads = (alias: string) => readsTableAlias(document, alias);
		const literal = (value: unknown) => holdsLiteral(document, value);
		if (reads("logEntity")) {
			requests.push("context");
			return Effect.succeed({
				data: {
					recentPlatforms: aggregateRows([]),
					recentConsumedOn: aggregateRows(fake.recent ?? []),
					entityPlatforms: aggregateRows(fake.platforms ?? []),
					entityConsumedOn: aggregateRows(fake.consumedOn ?? []),
					target: rowsResult(fake.target === undefined ? [] : [fake.target], {
						limit: 1,
						hasMore: false,
						nextCursor: null,
					}),
				},
			});
		}
		if (reads("seasonProbeEpisode")) {
			requests.push("episodeSeason");
			return Effect.succeed({
				data: {
					season: rowsResult(
						fake.episodeSeason === undefined ? [] : [{ seasonNumber: fake.episodeSeason }],
						{ limit: 1, hasMore: false, nextCursor: null },
					),
				},
			});
		}
		if (reads("logSeasonChoice")) {
			requests.push("seasonChoices");
			const targetSeasons = fake.target?.seasons;
			const items =
				typeof targetSeasons === "object" &&
				targetSeasons !== null &&
				"items" in targetSeasons &&
				Array.isArray(targetSeasons.items)
					? targetSeasons.items.filter(
							(row): row is Row => typeof row === "object" && row !== null && !Array.isArray(row),
						)
					: [];
			return Effect.succeed({
				data: {
					seasons: pagedRows(
						fake.seasonChoices ?? [items],
						rowsPagination(document, "seasons")?.after,
					),
				},
			});
		}
		if (reads("choiceEpisode")) {
			requests.push("choices");
			const season = Object.keys(fake.seasons ?? {})
				.map(Number)
				.find(literal);
			return Effect.succeed({
				data: {
					episodes: pagedRows(
						fake.seasons?.[season ?? -1] ?? [],
						rowsPagination(document, "episodes")?.after,
					),
				},
			});
		}
		if (reads("earlierEpisode")) {
			requests.push("earlier");
			const anchor = Object.keys(fake.earlier ?? {}).find((id) => literal(id));
			return Effect.succeed({
				data: {
					episodes: pagedRows(
						fake.earlier?.[anchor ?? ""] ?? [],
						rowsPagination(document, "episodes")?.after,
					),
				},
			});
		}
		if (reads("reviewLinkReview")) {
			const { reviews = [], occurrences = [] } = fake.reviewLinks ?? {};
			const pageInfo = { limit: 100, hasMore: false, nextCursor: null };
			return Effect.succeed({
				data: {
					reviews: rowsResult(reviews, pageInfo),
					occurrences: rowsResult(occurrences, pageInfo),
				},
			});
		}
		if (reads("podcastEpisodeEpisode")) {
			requests.push("podcast");
			return Effect.succeed({
				data: {
					episodes: pagedRows(fake.podcast ?? [], rowsPagination(document, "episodes")?.after),
				},
			});
		}
		return Effect.succeed({});
	};
