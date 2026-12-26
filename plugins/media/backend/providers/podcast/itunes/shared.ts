import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import { MediaSandboxError } from "../../../lib/failures";
import { collectGenreNames, genreName, mediaGenreGroups } from "../../../lib/media-genres";
import { type PodcastEpisode, podcastWithEpisodes } from "../../../lib/podcast-episodes";
import { positiveInt, trimmedString, type UnknownRecord } from "../../../lib/records";
import { releaseInstant } from "../../../lib/release-time";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { searchItem } from "../../../lib/search-item";
import { fetchVendorJson, fetchVendorText } from "../../../lib/vendors/http";
import { createXmlParser } from "../../../lib/xml";

type ItunesHost = Pick<ScriptHost, "httpCall">;
const idString = (value: unknown) => {
	if (typeof value === "number" && Number.isFinite(value)) {
		return String(value);
	}
	return typeof value === "string" ? value.trim() : "";
};
const resultsArray = (payload: unknown) => {
	return asArray(asRecord(payload)?.["results"]);
};
const bcp47ToItunes = (language: string) => {
	const locale = new Intl.Locale(language).maximize();
	if (locale.language === "en" && locale.script === "Latn") {
		return "en_us";
	}
	if (locale.language === "ja" && locale.script === "Jpan") {
		return "ja_jp";
	}
	return null;
};
const getPublishYear = (value: unknown) => {
	const parsed = stringValue(value);
	if (!parsed) {
		return null;
	}
	const parsedDate = DateTime.make(parsed);
	if (Option.isNone(parsedDate)) {
		return null;
	}
	return DateTime.getPartUtc(parsedDate.value, "year");
};
const getIsoDate = (value: unknown) => {
	const parsed = stringValue(value);
	if (!parsed) {
		return null;
	}
	const parsedDate = DateTime.make(parsed);
	if (Option.isNone(parsedDate)) {
		return null;
	}
	return DateTime.formatIsoDateUtc(parsedDate.value);
};
const artworkUrl = (item: UnknownRecord) =>
	["artworkUrl600", "artworkUrl100", "artworkUrl60", "artworkUrl30"]
		.map((key) => stringValue(item[key]))
		.find((url) => url !== null) ?? null;

/** Apple names a picture's size in its address and serves any size asked for. */
const sizedArtworkUrl = (url: string, size: number) =>
	url.replace(/\/\d+x\d+(?=bb[.-])/, `/${size}x${size}`);

const cover = (item: UnknownRecord) => {
	const url = artworkUrl(item);
	return url === null
		? []
		: [
				{
					type: "remote" as const,
					purpose: "cover" as const,
					url: sizedArtworkUrl(url, 1200),
					thumbnailUrl: sizedArtworkUrl(url, 300),
				},
			];
};
const buildSourceUrl = (externalId: string, title: string) => {
	const slug = encodeURIComponent(title.toLowerCase().replaceAll(/\s+/g, "-"));
	return `https://podcasts.apple.com/us/podcast/${slug}/id${externalId}`;
};
const itunesGet = (
	host: ItunesHost,
	endpoint: "lookup" | "search",
	params: Record<string, string>,
	failureMessage: string,
) => {
	const search = new URLSearchParams(params);
	return fetchVendorJson(
		host,
		"iTunes",
		failureMessage,
		"GET",
		`https://itunes.apple.com/${endpoint}?${search.toString()}`,
	);
};
const lookup = (host: ItunesHost, params: Record<string, string>) =>
	itunesGet(host, "lookup", params, "iTunes lookup request failed");
const translationResult = Effect.fn("itunesTranslationResult")(function* (
	item: null | UnknownRecord,
	nameKey: string,
	missing: string,
) {
	if (!item) {
		return yield* new MediaSandboxError({ message: missing });
	}
	const name = stringValue(item[nameKey]);
	if (!name) {
		return yield* new MediaSandboxError({
			message: `iTunes ${nameKey === "collectionName" ? "podcast" : "podcast episode"} is missing title`,
		});
	}
	const description = yield* normalizeRichDescription(
		item["description"],
		"https://podcasts.apple.com",
	);
	return { name, ...(description ? { properties: { description } } : {}) };
});
export const search = defineProviderOperation("search", (input, host) => {
	const resultLimit = Math.min(input.page * input.pageSize, 200);
	return itunesGet(
		host,
		"search",
		{
			lang: "en_us",
			media: "podcast",
			term: input.query,
			entity: "podcast",
			limit: String(resultLimit),
		},
		"iTunes search request failed",
	).pipe(
		Effect.map((payload) => {
			const results = resultsArray(payload);
			const hasMore = results.length === resultLimit && resultLimit < 200;
			const exhausted = results.length < resultLimit;
			const pagedResults = results.slice(
				(input.page - 1) * input.pageSize,
				input.page * input.pageSize,
			);
			const items = pagedResults.flatMap((raw) => {
				const item = asRecord(raw);
				const externalId = idString(item?.["collectionId"]);
				const title = trimmedString(item?.["collectionName"]);
				if (!item || !externalId || !title) {
					return [];
				}
				const image = artworkUrl(item);
				const publishYear = getPublishYear(item["releaseDate"]);
				return [
					searchItem({
						title,
						externalId,
						imageUrl: image,
						metadata: [stringValue(item["artistName"]), publishYear],
					}),
				];
			});
			return {
				items,
				details: {
					...(exhausted ? { totalItems: results.length } : {}),
					nextPage: hasMore ? input.page + 1 : null,
				},
			};
		}),
	);
});
/** An episode's stable ID: its feed GUID, which iTunes repeats as `episodeGuid`. */
const lookupEpisodeId = (episode: UnknownRecord) =>
	trimmedString(episode["episodeGuid"]) || idString(episode["trackId"]);
/** Apple's latest episodes, which cover the podcast only while it has at most 200. */
const lookupEpisodes = (
	host: ItunesHost,
	externalId: string,
	language: string,
	totalEpisodes: null | number,
) =>
	lookup(host, {
		id: externalId,
		lang: language,
		media: "podcast",
		entity: "podcastEpisode",
		limit: String(totalEpisodes ?? 200),
	}).pipe(
		Effect.flatMap((episodesPayload) =>
			Effect.gen(function* () {
				const episodes = uniqueEpisodes(
					resultsArray(episodesPayload).flatMap((raw): PodcastEpisode[] => {
						const episode = asRecord(raw);
						const id = episode ? lookupEpisodeId(episode) : "";
						const episodeTitle = trimmedString(episode?.["trackName"]);
						const publishDate = getIsoDate(episode?.["releaseDate"]);
						if (!episode || !id || !episodeTitle || !publishDate) {
							return [];
						}
						const runtimeMillis = episode["trackTimeMillis"];
						return [
							{
								id,
								number: 0,
								publishDate,
								title: episodeTitle,
								thumbnail: artworkUrl(episode),
								overview: stringValue(episode["description"]),
								airingAt: releaseInstant(episode["releaseDate"]),
								runtime:
									typeof runtimeMillis === "number" && Number.isFinite(runtimeMillis)
										? Math.trunc(runtimeMillis / 1000 / 60)
										: null,
							},
						];
					}),
				);
				if (totalEpisodes !== null && episodes.length < totalEpisodes) {
					return yield* new MediaSandboxError({
						message: `iTunes episode inventory is incomplete: expected ${totalEpisodes} unique episodes, received ${episodes.length}`,
					});
				}
				if (totalEpisodes === null && episodes.length >= 200) {
					return yield* new MediaSandboxError({
						message:
							"iTunes episode inventory is incomplete: unknown total reached the 200-episode source limit",
					});
				}
				return episodes;
			}),
		),
	);
const feedParser = createXmlParser({ attributes: true, isArray: (tagName) => tagName === "item" });
const feedText = (value: unknown) =>
	typeof value === "string" ? trimmedString(value) : trimmedString(asRecord(value)?.["#text"]);
/** Minutes in an `itunes:duration` of seconds, `MM:SS` or `HH:MM:SS`. */
const feedDurationMinutes = (value: unknown) => {
	const text = feedText(value);
	const parts = text === "" ? [] : text.split(":").map(Number);
	if (parts.length === 0 || parts.length > 3 || parts.some((part) => !(part >= 0))) {
		return null;
	}
	return Math.trunc(parts.reduce((seconds, part) => seconds * 60 + part, 0) / 60);
};
/** Every episode the podcast's own feed lists, since Apple's lookup returns only the latest 200. */
const feedEpisodes = (host: ItunesHost, feedUrl: string, totalEpisodes: null | number) =>
	fetchVendorText(host, "Podcast feed request failed", "GET", feedUrl, {
		headers: { Accept: "application/rss+xml, application/xml, text/xml" },
	}).pipe(
		Effect.flatMap((body) =>
			Effect.try({
				try: (): unknown => feedParser.parse(body),
				catch: () => new MediaSandboxError({ message: "Podcast feed is not valid XML" }),
			}),
		),
		Effect.flatMap((document) => {
			const channel = asRecord(asRecord(asRecord(document)?.["rss"])?.["channel"]);
			const episodes = uniqueEpisodes(
				asArray(channel?.["item"]).flatMap((raw): PodcastEpisode[] => {
					const item = asRecord(raw);
					const id = feedText(item?.["guid"]);
					const episodeTitle = feedText(item?.["title"]);
					const published = DateTime.make(feedText(item?.["pubDate"]));
					if (!item || !id || !episodeTitle || Option.isNone(published)) {
						return [];
					}
					return [
						{
							id,
							number: 0,
							title: episodeTitle,
							airingAt: DateTime.formatIso(published.value),
							runtime: feedDurationMinutes(item["itunes:duration"]),
							publishDate: DateTime.formatIsoDateUtc(published.value),
							thumbnail: trimmedString(asRecord(item["itunes:image"])?.["@_href"]) || null,
							overview: feedText(item["content:encoded"]) || feedText(item["description"]) || null,
						},
					];
				}),
			);
			return episodes.length === 0 && (totalEpisodes ?? 0) > 0
				? Effect.fail(new MediaSandboxError({ message: "Podcast feed lists no episodes" }))
				: Effect.succeed(episodes);
		}),
	);
const uniqueEpisodes = (episodes: ReadonlyArray<PodcastEpisode>) => {
	const unique = new Map<string, PodcastEpisode>();
	for (const episode of episodes) {
		if (!unique.has(episode.id)) {
			unique.set(episode.id, episode);
		}
	}
	return [...unique.values()];
};
/** Episodes in publish order, numbered from the first. */
const numberedEpisodes = (episodes: ReadonlyArray<PodcastEpisode>) =>
	[...episodes]
		.sort(
			(left, right) =>
				compareCodeUnits(left.publishDate, right.publishDate) ||
				compareCodeUnits(left.id, right.id),
		)
		.map((episode, index) => {
			episode.number = index + 1;
			return episode;
		});
export const details = defineProviderOperation("details", (input, host) => {
	const language = "en_us";
	return lookup(host, {
		lang: language,
		media: "podcast",
		entity: "podcast",
		id: input.externalId,
	}).pipe(
		Effect.flatMap((detailsPayload) =>
			Effect.gen(function* () {
				const podcast = asRecord(resultsArray(detailsPayload)[0]);
				if (!podcast) {
					return yield* new MediaSandboxError({ message: "Podcast not found" });
				}
				const title = trimmedString(podcast["collectionName"]);
				if (!title) {
					return yield* new MediaSandboxError({ message: "Podcast is missing title" });
				}
				const totalEpisodes = positiveInt(podcast["trackCount"]);
				const genres = yield* collectGenreNames("iTunes genres", podcast["genres"], (genre) =>
					typeof genre === "string" ? genre : genreName(genre),
				);
				const artistName = trimmedString(podcast["artistName"]);
				const rootMetadata = {
					name: title,
					properties: {
						publishDate: getIsoDate(podcast["releaseDate"]),
						unlinkedCreators: artistName ? [{ name: artistName, roleCode: "artist" }] : [],
						...(totalEpisodes === null ? {} : { totalEpisodes }),
						images: cover(podcast),
						sourceUrl: buildSourceUrl(input.externalId, title),
						publishYear: getPublishYear(podcast["releaseDate"]),
						description: yield* normalizeRichDescription(
							podcast["description"],
							"https://podcasts.apple.com",
						),
					},
					...(genres === null ? {} : { relatedEntityGroups: mediaGenreGroups("podcast", genres) }),
				};
				const feedUrl = trimmedString(podcast["feedUrl"]) || null;
				const episodes =
					feedUrl === null
						? yield* lookupEpisodes(host, input.externalId, language, totalEpisodes)
						: yield* feedEpisodes(host, feedUrl, totalEpisodes);
				return yield* podcastWithEpisodes(
					rootMetadata,
					feedUrl === null ? totalEpisodes : null,
					numberedEpisodes(episodes),
					{
						parentPodcastExternalId: input.externalId,
						descriptionBaseUrl: "https://podcasts.apple.com",
					},
				);
			}),
		),
	);
});
const findPodcastEpisode = (payload: unknown, externalId: string) => {
	for (const raw of resultsArray(payload)) {
		const item = asRecord(raw);
		if (item && lookupEpisodeId(item) === externalId) {
			return item;
		}
	}
	return null;
};
export const translate = defineProviderOperation("translate", (input, host) => {
	const providerLanguage = bcp47ToItunes(input.language);
	if (providerLanguage === null) {
		return Effect.succeed({});
	}
	if (input.entitySchemaSlug === "podcast") {
		return lookup(host, {
			media: "podcast",
			entity: "podcast",
			id: input.externalId,
			lang: providerLanguage,
		}).pipe(
			Effect.flatMap((payload) =>
				translationResult(
					asRecord(resultsArray(payload)[0]),
					"collectionName",
					"iTunes podcast not found",
				),
			),
		);
	}
	if (input.entitySchemaSlug === "podcast-episode") {
		const parentPodcastExternalId = stringValue(
			asRecord(input.properties)?.["parentPodcastExternalId"],
		);
		if (!parentPodcastExternalId) {
			return Effect.fail(
				new MediaSandboxError({
					message: "parentPodcastExternalId is required for iTunes episode translation",
				}),
			);
		}
		return lookup(host, {
			limit: "200",
			media: "podcast",
			lang: providerLanguage,
			entity: "podcastEpisode",
			id: parentPodcastExternalId,
		}).pipe(
			Effect.flatMap((payload) => {
				const episode = findPodcastEpisode(payload, input.externalId);
				return episode === null
					? Effect.succeed({})
					: translationResult(episode, "trackName", "iTunes podcast episode not found");
			}),
		);
	}
	return Effect.fail(
		new MediaSandboxError({
			message: "podcast.itunes translate supports only podcast and podcast-episode",
		}),
	);
});
