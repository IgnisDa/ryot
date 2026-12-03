import { Effect } from "@ryot-app/plugin-kit/effect";

import { normalizeRichDescription } from "./rich-description";

export type PodcastEpisode = {
	id: string;
	title: string;
	number: number;
	publishDate: string;
	runtime: null | number;
	airingAt: null | string;
	overview: null | string;
	thumbnail: null | string;
};

/**
 * Podcast details with `episodes` as its episode children, counting them when the source gave no
 * `totalEpisodes`. Episode descriptions resolve links against `descriptionBaseUrl`.
 */
export const podcastWithEpisodes = <Root extends { readonly properties: object }>(
	root: Root,
	totalEpisodes: null | number,
	episodes: ReadonlyArray<PodcastEpisode>,
	options: { readonly descriptionBaseUrl: string; readonly parentPodcastExternalId?: string },
) =>
	Effect.gen(function* () {
		const childEntities = yield* Effect.forEach(episodes, (episode) =>
			Effect.gen(function* () {
				return {
					externalId: episode.id,
					entitySchemaSlug: "podcast-episode",
					name: episode.title || `Episode ${episode.number}`,
					properties: {
						runtime: episode.runtime,
						airingAt: episode.airingAt,
						episodeNumber: episode.number,
						publishDate: episode.publishDate,
						...(options.parentPodcastExternalId === undefined
							? {}
							: { parentPodcastExternalId: options.parentPodcastExternalId }),
						description: yield* normalizeRichDescription(
							episode.overview,
							options.descriptionBaseUrl,
						),
						...(episode.thumbnail
							? {
									images: [
										{ url: episode.thumbnail, type: "remote" as const, purpose: "cover" as const },
									],
								}
							: {}),
					},
				};
			}),
		);
		return {
			...root,
			...(totalEpisodes === null
				? { properties: { ...root.properties, totalEpisodes: episodes.length } }
				: {}),
			childEntities,
			expectedChildEntitySchemaSlug: "podcast-episode",
		};
	});
