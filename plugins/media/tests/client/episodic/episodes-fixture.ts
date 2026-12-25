import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { mediaActivityLogger } from "../../../client/media/activity-log/state";
import type { MediaCursorPage } from "../../../client/media/cursor-page-state";
import { createMediaEpisodeCredits } from "../../../client/media/episode-credits";
import type {
	MediaEpisodeLog,
	MediaEpisodePageInput,
	MediaEpisodeRender,
} from "../../../client/media/episodes";
import { mediaEpisodeNumberLabel } from "../../../client/media/episodes-state";
import {
	creditCharacterSelection,
	mediaEpisodeCreditsRecipe,
	mediaPeopleRecipe,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { rowsResult } from "../query-result-fixture";
import { type EpisodicFixtureEpisode, episodicFixtureEpisodesRecipe } from "./recipes";

const EPISODIC_PAGE_LIMIT = 2;

export const episodicEpisodeRow = {
	runtime: 52,
	position: null,
	airingAt: null,
	id: "episode-1",
	episodeNumber: 1,
	restriction: null,
	state: "untracked",
	progressPercent: null,
	airingSourceUrl: null,
	publishDate: "2025-03-13",
	schemaSlug: "podcast-episode",
	name: "Episode 1: The Arrest",
	assetStatus: { state: "idle", availability: "none" },
	description: "A thirteen-year-old is arrested at dawn.",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/episode-1.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

export const episodicEpisode = (overrides: Record<string, unknown>) => ({
	...episodicEpisodeRow,
	...overrides,
});

export const episodicEpisodePageData = (input: {
	readonly nextCursor?: null | string;
	readonly episodes?: readonly Record<string, unknown>[];
}) => ({
	data: {
		episodes: rowsResult(input.episodes ?? [episodicEpisodeRow], {
			limit: EPISODIC_PAGE_LIMIT,
			nextCursor: input.nextCursor ?? null,
			hasMore: (input.nextCursor ?? null) !== null,
		}),
	},
});

export const decodeEpisodicEpisodePage = (
	input: {
		readonly nextCursor?: null | string;
		readonly episodes?: readonly Record<string, unknown>[];
	} = {},
) =>
	Result.getOrThrow(
		bindRecipe(episodicFixtureEpisodesRecipe({ reference: { kind: "self" } }), {
			containerId: "parent-1",
			limit: EPISODIC_PAGE_LIMIT,
		}).decode(episodicEpisodePageData(input)),
	);

export const episodicFixtureEpisodesQuery = createRyotQuery<
	MediaEpisodePageInput,
	MediaCursorPage<EpisodicFixtureEpisode>
>(({ input, client }) =>
	client.data.query(
		episodicFixtureEpisodesRecipe({ reference: { kind: "self" } }),
		{ containerId: input.containerId },
		{ pages: { episodes: { limit: EPISODIC_PAGE_LIMIT, after: input.after ?? undefined } } },
	),
);

export const EPISODIC_FIXTURE_RENDER: MediaEpisodeRender<EpisodicFixtureEpisode> = {
	aspect: "square",
	entitySchemaSlug: "podcast-episode",
	numberLabel: mediaEpisodeNumberLabel,
	originLabel: (episode) =>
		catalogMessage("home.episode-position", { episode: episode.episodeNumber }),
	stateLabels: {
		untracked: undefined,
		complete: catalogMessage("episodes.state-played"),
		in_progress: catalogMessage("browse.status.in-progress"),
	},
	activityEpisode: (episode) => ({
		id: episode.id,
		seasonNumber: null,
		name: episode.name,
		state: episode.state,
		runtime: episode.runtime,
		position: episode.position,
		episodeNumber: episode.episodeNumber,
		progressPercent: episode.progressPercent,
	}),
};

const EPISODIC_FIXTURE_LOGGER = mediaActivityLogger("podcast", { verb: "listen", kind: "podcast" });

export const EPISODIC_FIXTURE_LOG: MediaEpisodeLog = {
	parentEntityId: "parent-1",
	logger: EPISODIC_FIXTURE_LOGGER,
};

export const EPISODIC_FIXTURE_CREDITS = createMediaEpisodeCredits({
	recipes: {
		overviewRecipe: mediaEpisodeCreditsRecipe({ slug: "podcast-episode" }),
		peopleRecipe: mediaPeopleRecipe({
			slug: "podcast-episode",
			personFields: creditCharacterSelection,
		}),
	},
	copy: {
		title: catalogMessage("credits.cast-crew"),
		crew: catalogMessage("episode-credits.crew"),
		fullCredits: catalogMessage("episode-credits.full"),
		guestStars: catalogMessage("episode-credits.guest-stars"),
	},
});

export const episodicCreditRow = (overrides: Record<string, unknown>) => ({
	order: 0,
	image: null,
	isGuest: null,
	character: null,
	creditKinds: null,
	departments: null,
	isUncredited: null,
	isInMediaLibrary: false,
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "idle", availability: "missing" },
	...overrides,
});

const creditRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 12, hasMore: false, nextCursor: null });

export const episodicCreditsData = (input: {
	readonly crew: readonly Record<string, unknown>[];
	readonly guestStars: readonly Record<string, unknown>[];
}) => ({ data: { crew: creditRows(input.crew), guestStars: creditRows(input.guestStars) } });
